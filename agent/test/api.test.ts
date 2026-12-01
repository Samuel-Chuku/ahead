import { describe, expect, it } from "vitest";
import { keccak256, numberToHex, type Hex, type LocalAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { offerRequestTypedData, RequestVerifier } from "../src/api/auth";
import type { Logger } from "../src/log";
import { loadConfig, startupSummary } from "../src/config";
import { createLogger } from "../src/log";
import { createApp } from "../src/server";
import { NearAiClient, rationaleWriter } from "../src/underwriter/llm";
import { DEP, addr } from "./helpers/fakeChain";
import { CHAIN_ID, goodChain, setup } from "./helpers/underwriter";

const ORIGIN = "https://ahead.example";
let ids = 0;
const newId = (): Hex => keccak256(numberToHex(++ids, { size: 32 }));

async function signed(signer: LocalAccount, o: { merchant?: string; issuedAt: number; requestId?: Hex; outer?: string }) {
  const request = { merchant: (o.merchant ?? signer.address) as `0x${string}`, issuedAt: BigInt(o.issuedAt), requestId: o.requestId ?? newId() };
  const signature = await signer.signTypedData(offerRequestTypedData(CHAIN_ID, request));
  return { merchant: o.outer ?? request.merchant, request: { ...request, issuedAt: o.issuedAt }, signature };
}

async function api(o: { log?: Logger; llm?: NearAiClient } = {}) {
  const merchant = privateKeyToAccount(generatePrivateKey());
  const s = await setup({ chain: goodChain(merchant.address), log: o.log, rationale: o.llm ? rationaleWriter(o.llm, undefined, o.log) : undefined });
  let nowMs = s.pool.now * 1000;
  const app = createApp({
    indexer: s.indexer,
    agentStatus: () => s.monitor.status(),
    underwriter: s.uw,
    verifier: new RequestVerifier(CHAIN_ID, () => s.pool.now),
    corsOrigins: [ORIGIN],
    ipHeader: "x-test-ip",
    nowMs: () => nowMs,
    log: o.log,
  });
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    app.request("/offers", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const advance = (ms: number) => {
    nowMs += ms;
    s.pool.now += Math.floor(ms / 1000);
  };
  return { ...s, app, merchant, post, advance };
}

describe("Request signature", () => {
  it("a valid signed request gets an offer", async () => {
    const a = await api();
    const res = await a.post(await signed(a.merchant, { issuedAt: a.pool.now }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ decision: "offer", tier: "A", terms: { principal: "990000" } });
  });

  it("wrong signer, merchant mismatch, too old, in the future and a reused requestId each get a distinct error", async () => {
    const a = await api();
    const other = privateKeyToAccount(generatePrivateKey());
    const now = a.pool.now;
    const code = async (body: unknown) => {
      const r = await a.post(body);
      return [r.status, ((await r.json()) as { error: string }).error];
    };
    // Someone else signs a request naming the merchant.
    expect(await code(await signed(other, { merchant: a.merchant.address, issuedAt: now }))).toEqual([401, "wrong_signer"]);
    // The merchant signs for itself, but the request asks for another merchant's offer.
    expect(await code(await signed(a.merchant, { issuedAt: now, outer: other.address }))).toEqual([401, "merchant_mismatch"]);
    expect(await code(await signed(a.merchant, { issuedAt: now - 301 }))).toEqual([401, "request_expired"]);
    expect(await code(await signed(a.merchant, { issuedAt: now + 31 }))).toEqual([401, "request_in_future"]);
    const once = await signed(a.merchant, { issuedAt: now });
    expect((await a.post(once)).status).toBe(200);
    expect(await code(once)).toEqual([401, "request_replayed"]);
    const garbage = { ...(await signed(a.merchant, { issuedAt: now })), signature: `0x${"00".repeat(65)}` };
    expect(await code(garbage)).toEqual([401, "bad_signature"]);
    // The edges: exactly 300 s old and exactly 30 s ahead are still accepted.
    expect((await a.post(await signed(a.merchant, { issuedAt: now - 300 }))).status).toBe(200);
    expect((await a.post(await signed(a.merchant, { issuedAt: now + 30 }))).status).toBe(200); // 3rd counted request: rejected ones don't count
  });

  it("a reused requestId is accepted again after the 10-minute memory", async () => {
    const a = await api();
    const id = newId();
    expect((await a.post(await signed(a.merchant, { issuedAt: a.pool.now, requestId: id }))).status).toBe(200);
    a.advance(601_000);
    expect((await a.post(await signed(a.merchant, { issuedAt: a.pool.now, requestId: id }))).status).toBe(200);
  });
});

describe("Rate limits", () => {
  it("the 4th request in an hour from one merchant returns 429 with the existing offer; an hour later it is allowed", async () => {
    const a = await api();
    let first: { offerHash: string } | undefined;
    for (let i = 0; i < 3; i++) {
      const r = await a.post(await signed(a.merchant, { issuedAt: a.pool.now }));
      expect(r.status).toBe(200);
      first ??= (await r.json()) as { offerHash: string };
      a.advance(60_000);
    }
    const fourth = await a.post(await signed(a.merchant, { issuedAt: a.pool.now }));
    expect(fourth.status).toBe(429);
    const body = (await fourth.json()) as { error: string; existing: { offerHash: string } };
    expect(body.error).toBe("rate_limited");
    expect(body.existing.offerHash).toBe(first!.offerHash);
    a.advance(3_600_000 - 2 * 60_000);
    expect((await a.post(await signed(a.merchant, { issuedAt: a.pool.now }))).status).toBe(200);
  });

  it("the global limit (30 per hour) is enforced across merchants", async () => {
    const a = await api();
    for (let i = 0; i < 30; i++) {
      const m = privateKeyToAccount(generatePrivateKey());
      expect((await a.post(await signed(m, { issuedAt: a.pool.now }))).status).toBe(200); // declines, but answered
    }
    const r = await a.post(await signed(a.merchant, { issuedAt: a.pool.now }));
    expect(r.status).toBe(429);
    expect(((await r.json()) as { error: string }).error).toBe("rate_limited_global");
  });

  it("the features preview is limited to 30 per minute per IP", async () => {
    const a = await api();
    const get = (ip: string) => a.app.request(`/merchants/${a.merchant.address}/features`, { headers: { "x-test-ip": ip } });
    for (let i = 0; i < 30; i++) expect((await get("1.1.1.1")).status).toBe(200);
    expect((await get("1.1.1.1")).status).toBe(429);
    expect((await get("2.2.2.2")).status).toBe(200);
    a.advance(60_000);
    expect((await get("1.1.1.1")).status).toBe(200);
  });

  it("unauthenticated requests do not use up a merchant's quota", async () => {
    const a = await api();
    const other = privateKeyToAccount(generatePrivateKey());
    for (let i = 0; i < 5; i++) expect((await a.post(await signed(other, { merchant: a.merchant.address, issuedAt: a.pool.now }))).status).toBe(401);
    expect((await a.post(await signed(a.merchant, { issuedAt: a.pool.now }))).status).toBe(200);
  });
});

describe("Input limits", () => {
  it("a body over 4 KB is rejected", async () => {
    const a = await api();
    const body = JSON.stringify({ ...(await signed(a.merchant, { issuedAt: a.pool.now })), pad: "x".repeat(4 * 1024) });
    const r = await a.post(body, { "content-length": String(body.length) });
    expect(r.status).toBe(413);
  });

  it("an invalid address is rejected, in the body and in the path", async () => {
    const a = await api();
    const good = await signed(a.merchant, { issuedAt: a.pool.now });
    expect((await a.post({ ...good, merchant: "0x1234" })).status).toBe(400);
    expect((await a.post({ ...good, extra: 1 })).status).toBe(400); // unknown fields too
    expect((await a.post("not json")).status).toBe(400);
    expect((await a.app.request("/offers/0x1234")).status).toBe(400);
    expect((await a.app.request("/merchants/nope/features")).status).toBe(400);
    expect((await a.app.request("/decisions?limit=1000")).status).toBe(400);
  });

  it("a CORS origin not on the list is refused; a listed origin gets the CORS headers", async () => {
    const a = await api();
    const bad = await a.app.request("/health", { headers: { origin: "https://evil.example" } });
    expect(bad.status).toBe(403);
    const ok = await a.app.request("/health", { headers: { origin: ORIGIN } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    const pre = await a.app.request("/offers", { method: "OPTIONS", headers: { origin: ORIGIN, "access-control-request-method": "POST" } });
    expect(pre.status).toBe(204);
    const badPost = await a.post(await signed(a.merchant, { issuedAt: a.pool.now }), { origin: "https://evil.example" });
    expect(badPost.status).toBe(403);
  });
});

describe("Routes", () => {
  it("GET /offers/:merchant, /decisions and /merchants/:address/features return what the agent stored", async () => {
    const a = await api();
    expect((await a.app.request(`/offers/${a.merchant.address}`)).status).toBe(404);
    const made = (await (await a.post(await signed(a.merchant, { issuedAt: a.pool.now }))).json()) as { offerHash: string };
    const cur = await a.app.request(`/offers/${a.merchant.address.toLowerCase()}`);
    expect(cur.status).toBe(200);
    expect(((await cur.json()) as { offerHash: string }).offerHash).toBe(made.offerHash);
    const dec = (await (await a.app.request("/decisions?limit=5")).json()) as { asOfBlock: number; decisions: { decision: string }[] };
    expect(dec.asOfBlock).toBe(a.indexer.health().cursors["ahead"]);
    expect(dec.decisions.map((d) => d.decision)).toEqual(["offer"]);
    const f = (await (await a.app.request(`/merchants/${a.merchant.address}/features`)).json()) as { tier: string; features: { count30: number }; tiers: unknown[] };
    expect(f).toMatchObject({ tier: "A", features: { count30: 45 } });
    // The tier table comes with it, A first, with the thresholds and terms the policy uses.
    expect(f.tiers).toEqual([
      { tier: "A", minSales: 40, minDays: 7, feeBps: 600, holdbackBps: 1000, termDays: 60 },
      { tier: "B", minSales: 20, minDays: 4, feeBps: 900, holdbackBps: 1500, termDays: 45 },
      { tier: "C", minSales: 10, minDays: 2, feeBps: 1200, holdbackBps: 2000, termDays: 30 },
    ]);
    const h = (await (await a.app.request("/health")).json()) as { status: string; agent: string };
    expect(h).toMatchObject({ status: "ok", agent: "ok" });
  });

  it("GET /decisions gives each offer its acceptance tx once OfferAccepted is indexed, and declines none", async () => {
    const a = await api();
    const made = (await (await a.post(await signed(a.merchant, { issuedAt: a.pool.now }))).json()) as { offerHash: Hex };
    await a.post(await signed(privateKeyToAccount(generatePrivateKey()), { issuedAt: a.pool.now })); // a decline
    type D = { decisions: { decision: string; offerHash: string | null; acceptTxHash: string | null }[] };
    const before = ((await (await a.app.request("/decisions")).json()) as D).decisions;
    expect(before.map((d) => [d.decision, d.acceptTxHash])).toEqual([["decline", null], ["offer", null]]);

    const block = a.chain.head + 1n;
    const log = a.chain.poolEvent(block, "OfferAccepted", {
      advanceId: 1n, merchant: a.merchant.address, principal: 990_000n, fee: 59_400n, holdbackBps: 1000, termEnd: 0n, offerHash: made.offerHash,
    });
    a.chain.head = block + 2n;
    await a.indexer.syncTo();
    const after = ((await (await a.app.request("/decisions")).json()) as D).decisions;
    expect(after.map((d) => [d.decision, d.acceptTxHash])).toEqual([["decline", null], ["offer", log.transactionHash.toLowerCase()]]);
  });

  it("a stale index refuses offers and the preview with 503", async () => {
    const a = await api();
    for (let i = 0; i < 5; i++) a.rpc.breaker.failure();
    const r = await a.post(await signed(a.merchant, { issuedAt: a.pool.now }));
    expect(r.status).toBe(503);
    expect(((await r.json()) as { error: string }).error).toBe("rpc_down");
    expect((await a.app.request(`/merchants/${a.merchant.address}/features`)).status).toBe(503);
  });
});

describe("No key leak", () => {
  it("logs written during a full offer flow contain no private key, as hex or as a substring", async () => {
    let logs = "";
    const log = createLogger("trace", { write: (s: string) => void (logs += s) });
    // An LLM that fails, so the failure path logs too; its API key must not appear either.
    const llm = new NearAiClient({ apiKey: "sk-test-nearai-secret-0123456789", model: "m", timeoutMs: 50 }, async () => new Response("boom", { status: 500 }));
    const a = await api({ log, llm });
    // Startup: the real config, with both keys and a webhook, logged the way main.ts logs it.
    const config = loadConfig({
      RPC_URL: "http://127.0.0.1:8545", CHAIN_ID: "440050", TOKEN_ADDRESS: DEP.token, POOL_ADDRESS: DEP.pool, CHECKOUT_ADDRESS: DEP.checkout, DEPLOY_BLOCK: "1000",
      AGENT_PRIVATE_KEY: a.privateKey, NEARAI_API_KEY: "sk-test-nearai-secret-0123456789", NEARAI_MODEL: "m",
      DISCORD_WEBHOOK_URL: "https://discord.example/api/webhooks/1/hook-secret-abcdef0123456789",
    });
    log.info(startupSummary(config, 440050), "agent starting");
    await a.monitor.refresh();
    await a.post(await signed(a.merchant, { issuedAt: a.pool.now }));
    await a.post(await signed(a.merchant, { issuedAt: a.pool.now })); // reuse path
    await a.post(await signed(privateKeyToAccount(generatePrivateKey()), { issuedAt: a.pool.now })); // decline path
    await a.app.request(`/merchants/${a.merchant.address}/features`);
    await a.app.request("/decisions");
    await a.post({ broken: true }); // error path
    expect(logs.length).toBeGreaterThan(200); // the flow really logged
    expect(logs).toContain("offer issued");
    expect(logs).toContain("agent starting");
    const secrets = [a.privateKey!, "sk-test-nearai-secret-0123456789", "hook-secret-abcdef0123456789"];
    const lower = logs.toLowerCase();
    for (const secret of secrets) {
      const body = secret.toLowerCase().replace(/^0x/, "");
      expect(lower).not.toContain(body);
      // No 16-character window of the key either.
      for (let i = 0; i + 16 <= body.length; i++) expect(lower, `substring at ${i}`).not.toContain(body.slice(i, i + 16));
    }
    expect(addr(1)).toBeTruthy();
  });

  it("the logger redacts secret-named fields as a backstop, even when code logs them by mistake", () => {
    let out = "";
    const log = createLogger("info", { write: (x: string) => void (out += x) });
    const pk = generatePrivateKey();
    log.info({ privateKey: pk, AGENT_PRIVATE_KEY: pk, cfg: { NEARAI_API_KEY: "sk-abc-123456789", apiKey: "sk-abc-123456789" }, authorization: "Bearer sk-abc-123456789" }, "oops");
    expect(out).toContain("[redacted]");
    expect(out).not.toContain(pk.slice(2));
    expect(out).not.toContain("sk-abc-123456789");
  });
});
