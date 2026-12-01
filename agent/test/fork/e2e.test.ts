// Fork end-to-end (design doc Section 18, item 8): the real agent stack against a fork of Aevum (chain 440050):
// deploy, fund, register, merchant-good sells across 8 simulated UTC days, merchant-wash washes, both ask for an
// offer through the API, the good offer is accepted on-chain and repaid through sales until it closes, and the
// decision log, the offers table and the chain must agree. Reads Aevum's public RPC (anvil forks it); sends nothing to it.
import { readFileSync } from "node:fs";
import { aheadPoolAbi, erc20Abi } from "@aevum-kit/aevum";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPublicClient, createWalletClient, http, keccak256, numberToHex, parseEventLogs, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { offerRequestTypedData, RequestVerifier } from "../../src/api/auth";
import { aheadStreams, Indexer } from "../../src/indexer/sync";
import { RpcClient, viemReader } from "../../src/rpc/client";
import { createApp } from "../../src/server";
import { SqliteStore } from "../../src/store/sqlite";
import { AgentMonitor } from "../../src/underwriter/agentStatus";
import { viemPoolReader, type Offer } from "../../src/underwriter/chain";
import { rationaleWriter } from "../../src/underwriter/llm";
import { recoverOfferSigner, Underwriter, type OfferResult } from "../../src/underwriter/service";
import { demoOk, makeDeploy, rpc, salesSummary, startAnvil, tmpWalletPath, type Anvil, type DeployOut } from "../helpers/anvil";
import { tmpDb } from "../helpers/setup";

const AEVUM_RPC = process.env.AEVUM_RPC ?? "https://rpc-test.qday.info";
const CHAIN_ID = 440050;
const DAYS = 8;

let fork: Anvil;
let dep: DeployOut;
let env: Record<string, string>;
let pub: PublicClient;
let keys: Record<string, { address: Address; privateKey: Hex }>;
const acct = (name: string): PrivateKeyAccount => privateKeyToAccount(keys[name]!.privateKey);
const madeGood: number[] = [];

async function mine(n = 3) {
  await rpc(fork.url, "anvil_mine", [`0x${n.toString(16)}`]);
}
async function send(account: PrivateKeyAccount, address: Address, functionName: string, args: unknown[]) {
  const w = createWalletClient({ account, transport: http(fork.url), chain: { id: CHAIN_ID } as never });
  const gasPrice = await pub.getGasPrice();
  const hash = await w.writeContract({ address, abi: [...aheadPoolAbi, ...erc20Abi], functionName, args, type: "legacy", gasPrice } as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${functionName} reverted`);
  return r;
}

beforeAll(async () => {
  fork = await startAnvil(["--fork-url", AEVUM_RPC, "--chain-id", String(CHAIN_ID)]);
  const walletsPath = tmpWalletPath();
  env = { AHEAD_WALLETS: walletsPath, FORK_RPC: fork.url };
  await demoOk("wallets", [], env);
  keys = JSON.parse(readFileSync(walletsPath, "utf8")).wallets;
  dep = await makeDeploy("deploy-fork", { FORK_PORT: String(fork.port), AGENT_ADDRESS: keys.agent!.address });
  Object.assign(env, { CHECKOUT_ADDRESS: dep.checkout, POOL_ADDRESS: dep.pool, TOKEN_ADDRESS: dep.token });
  pub = createPublicClient({ transport: http(fork.url) });
  await demoOk("fund", ["--network", "fork"], env);
  await demoOk("register", ["--network", "fork"], env);

  // merchant-good: 6 sales a day for 8 UTC days, recycling through the treasury each day.
  for (let d = 0; d < DAYS; d++) {
    const r = await demoOk("sales", ["--network", "fork", "--merchant", "good", "--count", "6", "--min", "0.03", "--max", "0.07", "--run", `e2e-day-${d}`], env);
    madeGood.push(salesSummary(r.stdout).made);
    await demoOk("recycle", ["--network", "fork"], env);
    await rpc(fork.url, "evm_increaseTime", [86_400]);
    await mine(1);
  }
  // merchant-wash funds its own two buyers and sells to them.
  await demoOk("wash-setup", ["--network", "fork"], env);
  await demoOk("sales", ["--network", "fork", "--merchant", "wash", "--count", "10", "--min", "0.02", "--max", "0.04", "--run", "e2e-wash"], env);
  // The lender's 2.5 tUSD8 goes into the pool.
  await send(acct("lender"), dep.token, "approve", [dep.pool, 2_500_000n]);
  await send(acct("lender"), dep.pool, "deposit", [2_500_000n]);
  await mine();
});

afterAll(async () => {
  await fork?.stop();
});

describe("Fork end-to-end", () => {
  it("good gets an offer in the expected tier, wash is declined for wash_share, the offer is accepted and repaid, and the log, offers table and chain agree", async () => {
    expect(madeGood).toEqual(Array(DAYS).fill(6));

    // The real agent stack. Transfers are indexed from the deploy block (wash funding happens after it).
    const store = new SqliteStore(tmpDb());
    const indexer = new Indexer(new RpcClient(viemReader(fork.url)), store, aheadStreams(dep, 0));
    await indexer.syncTo();
    const reader = viemPoolReader(fork.url, dep.pool);
    const agent = acct("agent");
    const monitor = new AgentMonitor(reader, agent.address);
    expect(await monitor.refresh()).toBe("ok");
    const uw = new Underwriter({ store, indexer, reader, monitor, account: agent, chainId: CHAIN_ID, pool: dep.pool, rationale: rationaleWriter(undefined) });
    const app = createApp({ indexer, agentStatus: () => monitor.status(), underwriter: uw, verifier: new RequestVerifier(CHAIN_ID) });

    let n = 0;
    const ask = async (name: string): Promise<OfferResult> => {
      const m = acct(name);
      const request = { merchant: m.address, issuedAt: BigInt(Math.floor(Date.now() / 1000)), requestId: keccak256(numberToHex(++n, { size: 32 })) };
      const signature = await m.signTypedData(offerRequestTypedData(CHAIN_ID, request));
      const res = await app.request("/offers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ merchant: m.address, request: { ...request, issuedAt: Number(request.issuedAt) }, signature }),
      });
      expect(res.status, await res.clone().text()).toBe(200);
      return (await res.json()) as OfferResult;
    };

    // Good: tier A (48 sales over 8 UTC days, 6 payers), principal = 20% of organic volume, rounded down to 0.01.
    const good = await ask("merchant-good");
    expect(good.decision).toBe("offer");
    expect(good.features.count30).toBe(48);
    expect(good.features.activeDays30).toBeGreaterThanOrEqual(7);
    expect(good.features.payers30).toBe(6);
    expect(good.features.washShareBps).toBe(0);
    expect(good.tier).toBe("A");
    const expected = ((BigInt(good.features.organic30) * 2_000n) / 10_000n / 10_000n) * 10_000n;
    expect(good.terms).toMatchObject({ principal: expected.toString(), feeBps: 600, holdbackBps: 1000, termDays: 60 });

    // Signature validity: the pool's own digest, recovered to the agent.
    const offer: Offer = { ...good.offer!, principal: BigInt(good.offer!.principal), nonce: BigInt(good.offer!.nonce), expiresAt: BigInt(good.offer!.expiresAt) };
    expect(await pub.readContract({ address: dep.pool, abi: aheadPoolAbi, functionName: "hashOffer", args: [offer] })).toBe(good.offerHash);
    expect(await recoverOfferSigner(CHAIN_ID, dep.pool, offer, good.signature!)).toBe(agent.address);

    // Wash: declined, wash_share first.
    const wash = await ask("merchant-wash");
    expect(wash.decision).toBe("decline");
    expect(wash.reasons[0]).toBe("wash_share");
    expect(wash.features.washShareBps).toBe(10_000);

    // Accept the good offer on-chain.
    const goodBefore = await pub.readContract({ address: dep.token, abi: erc20Abi, functionName: "balanceOf", args: [keys["merchant-good"]!.address] });
    await send(acct("merchant-good"), dep.pool, "acceptOffer", [offer, good.signature]);
    const goodAfter = await pub.readContract({ address: dep.token, abi: erc20Abi, functionName: "balanceOf", args: [keys["merchant-good"]!.address] });
    expect(goodAfter - goodBefore).toBe(offer.principal);
    await mine();
    await indexer.syncTo();

    // With the advance open, a new request is declined and the stored offer is marked accepted.
    const again = await ask("merchant-good");
    expect(again.decision).toBe("decline");
    expect(again.reasons[0]).toBe("advance_exists");
    const [row] = await store.query<{ status: string }>("SELECT status FROM offers WHERE offer_hash = ?", [good.offerHash!]);
    expect(row!.status).toBe("accepted");

    // Repay through sales: 10% of each sale goes to the pool until the advance closes.
    let status = 1;
    for (let round = 0; round < 12 && status !== 2; round++) {
      await demoOk("sales", ["--network", "fork", "--merchant", "good", "--count", "6", "--min", "0.2", "--max", "0.3", "--run", `e2e-repay-${round}`], env);
      await demoOk("recycle", ["--network", "fork"], env);
      status = Number((await pub.readContract({ address: dep.pool, abi: aheadPoolAbi, functionName: "activeAdvance", args: [keys["merchant-good"]!.address] })).status);
    }
    expect(status).toBe(2); // Repaid
    await mine();
    await indexer.syncTo();

    // The chain, the decision log and the offers table agree.
    const logs = parseEventLogs({ abi: aheadPoolAbi, logs: await pub.getLogs({ address: dep.pool, fromBlock: dep.deployBlock, toBlock: "latest" }) });
    const accepted = logs.filter((l) => l.eventName === "OfferAccepted") as unknown as { args: { offerHash: Hex; principal: bigint; fee: bigint; holdbackBps: number; merchant: Address } }[];
    expect(accepted).toHaveLength(1);
    expect(accepted[0]!.args.offerHash).toBe(good.offerHash);
    expect(accepted[0]!.args.principal.toString()).toBe(good.terms!.principal);
    expect(accepted[0]!.args.fee.toString()).toBe(good.terms!.fee);
    expect(accepted[0]!.args.holdbackBps).toBe(good.terms!.holdbackBps);
    const repaid = (logs.filter((l) => l.eventName === "Repaid") as unknown as { args: { amount: bigint } }[]).reduce((a, l) => a + l.args.amount, 0n);
    expect(repaid.toString()).toBe(good.terms!.totalOwed);
    expect(logs.some((l) => l.eventName === "AdvanceClosed")).toBe(true);

    const indexed = await store.query<{ event: string; n: number }>("SELECT event, count(*) AS n FROM ahead_events WHERE contract = 'pool' GROUP BY event");
    const count = (e: string) => indexed.find((x) => x.event === e)?.n ?? 0;
    expect(count("OfferAccepted")).toBe(1);
    expect(count("AdvanceClosed")).toBe(1);
    expect(count("Repaid")).toBe(logs.filter((l) => l.eventName === "Repaid").length);

    const decisions = await uw.decisions(10);
    const goodOffer = decisions.find((d) => d.offerHash === good.offerHash)!;
    expect(goodOffer).toMatchObject({ decision: "offer", tier: "A", terms: good.terms, rationaleSource: "template" });
    expect(decisions.find((d) => d.id === wash.decisionId)).toMatchObject({ decision: "decline", reasons: wash.reasons });
    expect(decisions.find((d) => d.id === again.decisionId)).toMatchObject({ decision: "decline", reasons: ["advance_exists"] });
    const offers = await store.query<{ offer_hash: string; status: string; principal: string }>("SELECT offer_hash, status, principal FROM offers");
    expect(offers).toEqual([{ offer_hash: good.offerHash, status: "accepted", principal: good.terms!.principal }]);

    console.log("E2E_REPORT " + JSON.stringify({ tier: good.tier, terms: good.terms, features: good.features, wash: wash.reasons, repaid: repaid.toString() }));
    await store.close();
  });
});
