import { describe, expect, it, vi } from "vitest";
import type { Address, Hex, LocalAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { AgentMonitor, agentStatusOf } from "../src/underwriter/agentStatus";
import type { AgentOnChain, Offer, PoolReader } from "../src/underwriter/chain";
import { DAY } from "../src/underwriter/features";
import { offerHash } from "../src/underwriter/offers";
import type { PoolState } from "../src/underwriter/policy";
import { recoverOfferSigner, RefusedError, Underwriter, type RationaleWriter } from "../src/underwriter/service";
import { NearAiClient, rationaleWriter, type FetchFn } from "../src/underwriter/llm";
import { templateRationale } from "../src/underwriter/rationale";
import { BASE_TIME, DEP, FakeChain, addr } from "./helpers/fakeChain";
import { rig } from "./helpers/setup";

const CHAIN_ID = 440050;
const M = addr(0x111);
const P = [1, 2, 3, 4, 5, 6].map((i) => addr(0x200 + i));
const SPH = 3600;
const DAY0 = Math.ceil(BASE_TIME / DAY) * DAY + 50 * DAY;
const at = (d: number, hour = 12) => BigInt(Math.round((DAY0 + d * DAY + hour * 3600 - BASE_TIME) / SPH));
const usd = (s: string) => BigInt(Math.round(Number(s) * 1e6));

/** A tier-A merchant: 45 sales of 0.11 over 9 days from 6 payers, so 4.95 tUSD8 organic → offer 0.99. */
function goodChain(): FakeChain {
  const c = new FakeChain(at(40) + 2n);
  c.secondsPerBlock = SPH;
  c.registered(DEP.deployBlock, M);
  for (let i = 0; i < 45; i++) c.paid(at(30 + (i % 9), 8 + (i % 10)), M, P[i % 6]!, 110_000n);
  return c;
}

class FakePool implements PoolReader {
  state: PoolState = {
    limits: {
      maxPerMerchant: usd("1.5"), maxExposure: usd("2.5"), dailyCap: usd("2"),
      minFeeBps: 300, maxFeeBps: 1200, minHoldbackBps: 500, maxHoldbackBps: 2500, minTermDays: 7, maxTermDays: 90,
    },
    idleCash: usd("2.5"),
    outstandingPrincipal: 0n,
    dailyOriginatedToday: 0n,
    advanceStatus: 0,
  };
  agent: AgentOnChain;
  used = new Set<bigint>();
  hashOverride: Hex | undefined;
  now: number;
  constructor(private readonly chain: FakeChain, agent: Address) {
    this.agent = { agent, expiry: 0, revoked: false };
    this.now = chain.time(chain.head);
    this.agent.expiry = this.now + 10 * DAY;
  }
  chainTime = async () => this.now;
  blockTime = async (b: bigint) => this.chain.time(b);
  poolState = async () => structuredClone(this.state);
  agentOnChain = async () => ({ ...this.agent });
  hashOffer = async (o: Offer) => this.hashOverride ?? offerHash(CHAIN_ID, DEP.pool, o);
  usedNonce = async (n: bigint) => this.used.has(n);
}

async function setup(o: { account?: LocalAccount | null; chain?: FakeChain; rationale?: RationaleWriter } = {}) {
  const chain = o.chain ?? goodChain();
  const r = rig({ chain });
  await r.indexer.syncTo();
  const key = privateKeyToAccount(generatePrivateKey());
  const account = o.account === null ? undefined : (o.account ?? key);
  const signSpy = account ? vi.spyOn(account, "signTypedData") : undefined;
  const pool = new FakePool(chain, (account ?? key).address);
  const monitor = new AgentMonitor(pool, account?.address, () => pool.now);
  await monitor.refresh();
  const rationale = vi.fn<RationaleWriter>(o.rationale ?? (async () => ({ text: "ok", source: "template" as const })));
  const uw = new Underwriter({ store: r.store, indexer: r.indexer, reader: pool, monitor, account, chainId: CHAIN_ID, pool: DEP.pool, rationale, now: () => pool.now });
  const rows = async () => {
    const [x] = await r.store.query<{ o: number; d: number }>("SELECT (SELECT count(*) FROM offers) AS o, (SELECT count(*) FROM decisions) AS d");
    return x!;
  };
  return { ...r, chain, pool, monitor, uw, account, signSpy, rationale, rows };
}

const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof RefusedError) return e.code;
    throw e;
  }
  return "no refusal";
};

describe("Agent gate", () => {
  it("expired, revoked or mismatch means a refusal, with nothing signed or stored", async () => {
    for (const [mutate, code] of [
      [(p: FakePool) => (p.agent.expiry = p.now - 1), "agent_expired"],
      [(p: FakePool) => (p.agent.revoked = true), "agent_revoked"],
      [(p: FakePool) => (p.agent.agent = addr(0xbad)), "agent_mismatch"],
    ] as const) {
      const s = await setup();
      mutate(s.pool);
      await s.monitor.refresh();
      expect(await refusal(s.uw.requestOffer(M))).toBe(code);
      expect(s.signSpy).not.toHaveBeenCalled();
      expect(s.rationale).not.toHaveBeenCalled();
      expect(await s.rows()).toEqual({ o: 0, d: 0 });
    }
  });

  it("no agent key configured means a refusal (agent_missing)", async () => {
    const s = await setup({ account: null });
    expect(await refusal(s.uw.requestOffer(M))).toBe("agent_missing");
    expect(await s.rows()).toEqual({ o: 0, d: 0 });
  });

  it("status values: ok, expiring within 24 h (still signs), expired, revoked, mismatch, missing, unknown", () => {
    const me = addr(1);
    const on = (o: Partial<AgentOnChain> = {}): AgentOnChain => ({ agent: me, expiry: 1_000_000, revoked: false, ...o });
    expect(agentStatusOf(me, on(), 1_000_000 - 86_401)).toBe("ok");
    expect(agentStatusOf(me, on(), 1_000_000 - 86_400)).toBe("expiring");
    expect(agentStatusOf(me, on(), 1_000_000)).toBe("expired");
    expect(agentStatusOf(me, on({ revoked: true }), 0)).toBe("revoked");
    expect(agentStatusOf(me, on({ agent: addr(2) }), 0)).toBe("mismatch");
    expect(agentStatusOf(undefined, on(), 0)).toBe("missing");
    expect(agentStatusOf(me, undefined, 0)).toBe("unknown");
  });

  it("an expiring agent still gets offers", async () => {
    const s = await setup();
    s.pool.agent.expiry = s.pool.now + 3600;
    await s.monitor.refresh();
    expect(s.monitor.status()).toBe("expiring");
    expect((await s.uw.requestOffer(M)).decision).toBe("offer");
  });
});

describe("Freshness gate", () => {
  it("index stale means a refusal, with no offer signed and no rationale (LLM) call", async () => {
    const s = await setup();
    s.chain.head += 100n; // chain moves on; the indexer has not caught up
    await s.indexer.tick().catch(() => {});
    const stale = rig({ chain: s.chain, sync: { maxChunksPerTick: 1, maxBlockRange: 1 } });
    await stale.indexer.tick();
    const uw = new Underwriter({ store: stale.store, indexer: stale.indexer, reader: s.pool, monitor: s.monitor, account: s.account, chainId: CHAIN_ID, pool: DEP.pool, rationale: s.rationale });
    expect(stale.indexer.health().status).toBe("stale");
    expect(await refusal(uw.requestOffer(M))).toBe("index_stale");
    expect(await refusal(uw.preview(M))).toBe("index_stale");
    expect(s.signSpy).not.toHaveBeenCalled();
    expect(s.rationale).not.toHaveBeenCalled();
  });

  it("rpc_down means a refusal, with no offer signed and no rationale call", async () => {
    const s = await setup();
    for (let i = 0; i < 5; i++) s.rpc.breaker.failure();
    expect(s.indexer.health().status).toBe("rpc_down");
    expect(await refusal(s.uw.requestOffer(M))).toBe("rpc_down");
    expect(s.signSpy).not.toHaveBeenCalled();
    expect(s.rationale).not.toHaveBeenCalled();
    expect(await s.rows()).toEqual({ o: 0, d: 0 });
  });
});

describe("Signature validity", () => {
  it("the offer is signed by the agent over the pool's own digest", async () => {
    const s = await setup();
    const r = await s.uw.requestOffer(M);
    expect(r.decision).toBe("offer");
    const offer: Offer = {
      ...r.offer!,
      principal: BigInt(r.offer!.principal),
      nonce: BigInt(r.offer!.nonce),
      expiresAt: BigInt(r.offer!.expiresAt),
    };
    expect(r.offerHash).toBe(await s.pool.hashOffer(offer));
    expect(await recoverOfferSigner(CHAIN_ID, DEP.pool, offer, r.signature!)).toBe(s.account!.address);
    expect(r.offer!.expiresAt).toBe(s.pool.now + 3600);
    expect(r).toMatchObject({ tier: "A", terms: { principal: "990000", feeBps: 600, holdbackBps: 1000, termDays: 60, fee: "59400", totalOwed: "1049400" } });
  });

  it("if the pool's digest differs from ours (wrong chain or pool), nothing is signed or stored", async () => {
    const s = await setup();
    s.pool.hashOverride = `0x${"ab".repeat(32)}`;
    expect(await refusal(s.uw.requestOffer(M))).toBe("offer_hash_mismatch");
    expect(s.signSpy).not.toHaveBeenCalled();
    expect(await s.rows()).toEqual({ o: 0, d: 0 });
  });

  it("nonces are random 256-bit values", async () => {
    const a = await setup();
    const b = await setup();
    const n1 = BigInt((await a.uw.requestOffer(M)).offer!.nonce);
    const n2 = BigInt((await b.uw.requestOffer(M)).offer!.nonce);
    expect(n1).not.toBe(n2);
    expect(n1 > 2n ** 128n || n2 > 2n ** 128n).toBe(true);
  });
});

describe("Idempotency", () => {
  it("the same merchant twice within the TTL gets the same offer", async () => {
    const s = await setup();
    const first = await s.uw.requestOffer(M);
    s.pool.now += 1800;
    const second = await s.uw.requestOffer(M);
    expect(second.reused).toBe(true);
    expect(second.offerHash).toBe(first.offerHash);
    expect(second.signature).toBe(first.signature);
    expect(second.decisionId).toBe(first.decisionId);
    expect(s.signSpy).toHaveBeenCalledTimes(1);
    expect(await s.rows()).toEqual({ o: 1, d: 1 });
    expect((await s.uw.currentOffer(M))!.offerHash).toBe(first.offerHash);
  });

  it("after a cap change makes it invalid, a fresh offer is issued and the old one is marked stale", async () => {
    const s = await setup();
    const first = await s.uw.requestOffer(M);
    s.pool.state.idleCash = usd("0.5"); // the pool can no longer fund 0.99
    const second = await s.uw.requestOffer(M);
    expect(second.reused).toBe(false);
    expect(second.offerHash).not.toBe(first.offerHash);
    expect(second.terms!.principal).toBe("500000");
    const status = await s.store.query<{ offer_hash: string; status: string }>("SELECT offer_hash, status FROM offers ORDER BY created_at, rowid");
    expect(status.map((x) => x.status)).toEqual(["stale", "open"]);
  });

  it("each cap and bound triggers the recheck: exposure, daily cap, limits, an advance", async () => {
    for (const change of [
      (p: FakePool) => (p.state.outstandingPrincipal = usd("2")),
      (p: FakePool) => (p.state.dailyOriginatedToday = usd("1.5")),
      (p: FakePool) => (p.state.limits.maxPerMerchant = usd("0.5")),
      (p: FakePool) => (p.state.limits.maxFeeBps = 500),
    ]) {
      const s = await setup();
      const first = await s.uw.requestOffer(M);
      change(s.pool);
      const second = await s.uw.requestOffer(M);
      expect(second.offerHash).not.toBe(first.offerHash);
    }
  });

  it("an expired offer is not returned again", async () => {
    const s = await setup();
    const first = await s.uw.requestOffer(M);
    s.pool.now += 3600;
    const second = await s.uw.requestOffer(M);
    expect(second.offerHash).not.toBe(first.offerHash);
    expect(await s.uw.currentOffer(M)).toMatchObject({ offerHash: second.offerHash });
  });

  it("two requests at the same moment produce one offer", async () => {
    const s = await setup();
    const [a, b] = await Promise.all([s.uw.requestOffer(M), s.uw.requestOffer(M)]);
    expect(a.offerHash).toBe(b.offerHash);
    expect((await s.rows()).o).toBe(1);
  });
});

describe("Accepted offer cleared", () => {
  it("after OfferAccepted is indexed, a new request is declined with advance_exists", async () => {
    const s = await setup();
    const first = await s.uw.requestOffer(M);
    s.chain.head += 3n;
    s.chain.poolEvent(s.chain.head - 2n, "OfferAccepted", {
      advanceId: 1n, merchant: M, principal: 990_000n, fee: 59_400n, holdbackBps: 1000, termEnd: 2_000_000_000n, offerHash: first.offerHash,
    });
    await s.indexer.syncTo();
    s.pool.state.advanceStatus = 1; // the indexed event alone (not usedNonce) must mark the offer accepted
    const next = await s.uw.requestOffer(M);
    expect(next.decision).toBe("decline");
    expect(next.reasons[0]).toBe("advance_exists");
    const [row] = await s.store.query<{ status: string }>("SELECT status FROM offers WHERE offer_hash = ?", [first.offerHash!]);
    expect(row!.status).toBe("accepted");
    expect(await s.uw.currentOffer(M)).toBeNull();
  });

  it("a used nonce (accepted on-chain, not yet indexed) is never returned again", async () => {
    const s = await setup();
    const first = await s.uw.requestOffer(M);
    s.pool.used.add(BigInt(first.offer!.nonce));
    const next = await s.uw.requestOffer(M);
    expect(next.offerHash).not.toBe(first.offerHash);
    const [row] = await s.store.query<{ status: string }>("SELECT status FROM offers WHERE offer_hash = ?", [first.offerHash!]);
    expect(row!.status).toBe("accepted");
  });
});

describe("Decisions and preview", () => {
  it("every offer and decline is logged with features, terms and reasons", async () => {
    const s = await setup();
    await s.uw.requestOffer(M);
    const wash = addr(0x777);
    s.chain.registered(s.chain.head - 2n, wash);
    await s.indexer.syncTo();
    const d = await s.uw.requestOffer(wash);
    expect(d.decision).toBe("decline");
    const log = await s.uw.decisions(10);
    expect(log.map((x) => x.decision)).toEqual(["decline", "offer"]);
    expect(log[0]).toMatchObject({ reasons: ["too_few_sales", "too_few_payers"], terms: null, offerHash: null, rationale: "ok" });
    expect(log[1]).toMatchObject({ tier: "A", terms: { principal: "990000" } });
    expect((log[1]!.features as { count30: number }).count30).toBe(45);
  });

  it("the features preview returns the tier without signing or storing anything", async () => {
    const s = await setup();
    const p = await s.uw.preview(M);
    expect(p.tier).toBe("A");
    expect(p.features.count30).toBe(45);
    expect(s.signSpy).not.toHaveBeenCalled();
    expect(await s.rows()).toEqual({ o: 0, d: 0 });
  });
});

describe("LLM failure (in the offer flow)", () => {
  it("timeout, 5xx and an open breaker each produce the template rationale and still return the signed offer", async () => {
    const hang: FetchFn = async (_u, init) => new Promise((_r, rej) => init.signal?.addEventListener("abort", () => rej(new Error("aborted"))));
    const http500: FetchFn = async () => new Response("down", { status: 500 });
    const opened = new NearAiClient({ apiKey: "k", model: "m", timeoutMs: 50 }, http500);
    for (let i = 0; i < 3; i++) opened.breaker.failure();
    for (const c of [
      new NearAiClient({ apiKey: "k", model: "m", timeoutMs: 50 }, hang),
      new NearAiClient({ apiKey: "k", model: "m", timeoutMs: 50 }, http500),
      opened,
    ]) {
      const s = await setup({ rationale: rationaleWriter(c) });
      const r = await s.uw.requestOffer(M);
      expect(r.decision).toBe("offer");
      expect(r.signature).toMatch(/^0x[0-9a-f]{130}$/);
      expect(r.rationaleSource).toBe("template");
      expect(r.rationale).toBe(templateRationale(
        { decision: "offer", tier: "A", binding: "volume", reasons: [], terms: { principal: 990_000n, feeBps: 600, holdbackBps: 1000, termDays: 60, fee: 59_400n, totalOwed: 1_049_400n } },
        r.features,
      ));
      const [row] = await s.store.query<{ rationale_source: string }>("SELECT rationale_source FROM decisions WHERE id = ?", [r.decisionId]);
      expect(row!.rationale_source).toBe("template");
    }
  });

  it("a valid LLM draft is stored with source llm", async () => {
    const text =
      "Approved at tier A: an advance of 0.99 tUSD8 with a 6% fee, a 10% holdback and a 60-day term, based on 45 sales from 6 buyers over 9 active days.";
    const ok: FetchFn = async () => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
    const s = await setup({ rationale: rationaleWriter(new NearAiClient({ apiKey: "k", model: "m" }, ok)) });
    const r = await s.uw.requestOffer(M);
    expect(r).toMatchObject({ rationale: text, rationaleSource: "llm" });
  });
});
