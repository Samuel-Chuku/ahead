// Fork integration (design doc Section 18, item 7, D8). Starts its own `make fork`-style anvil on a free port
// (chain 440050, forked from Aevum's public RPC, which is only read), deploys with the Phase 1 script, runs the
// demo scripts, then runs the real indexer loop (5 s ticks, real RPC limits) until it catches up.
import { readFileSync, writeFileSync } from "node:fs";
import { aheadCheckoutAbi, getLogsChunked } from "@aevum-kit/aevum";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPublicClient, http, type Address, type PublicClient } from "viem";
import { fundingEdges, salesFor } from "../../src/indexer/queries";
import { aheadStreams, Indexer } from "../../src/indexer/sync";
import { RpcClient, viemReader } from "../../src/rpc/client";
import { SqliteStore } from "../../src/store/sqlite";
import { demoOk, makeDeploy, rpc, salesSummary, startAnvil, tmpWalletPath, type Anvil, type DeployOut } from "../helpers/anvil";
import { tmpDb } from "../helpers/setup";

const AEVUM_RPC = process.env.AEVUM_RPC ?? "https://rpc-test.qday.info";
const LOOKBACK = 604_800;

let fork: Anvil;
let dep: DeployOut;
let env: Record<string, string>;
let pub: PublicClient;
let goodMerchant: Address;
let washMerchant: Address;
let washBuyers: string[];
const salesOut: Record<string, ReturnType<typeof salesSummary>> = {};

beforeAll(async () => {
  fork = await startAnvil(["--fork-url", AEVUM_RPC, "--chain-id", "440050"]);
  const walletsPath = tmpWalletPath();
  env = { AHEAD_WALLETS: walletsPath, FORK_RPC: fork.url };
  await demoOk("wallets", [], env);
  const w = JSON.parse(readFileSync(walletsPath, "utf8"));
  goodMerchant = w.wallets["merchant-good"].address;
  washMerchant = w.wallets["merchant-wash"].address;
  washBuyers = [w.wallets["wash-buyer-1"].address.toLowerCase(), w.wallets["wash-buyer-2"].address.toLowerCase()];
  dep = await makeDeploy("deploy-fork", { FORK_PORT: String(fork.port), AGENT_ADDRESS: w.wallets.agent.address });
  Object.assign(env, { CHECKOUT_ADDRESS: dep.checkout, POOL_ADDRESS: dep.pool, TOKEN_ADDRESS: dep.token });
  await demoOk("fund", ["--network", "fork"], env);
  await demoOk("register", ["--network", "fork"], env);
  await demoOk("wash-setup", ["--network", "fork"], env);
  const good = await demoOk("sales", ["--network", "fork", "--merchant", "good", "--count", "20", "--run", "fork-good"], env);
  // Section 18 gives merchant-wash 0.5 tUSD8 for its buyers; 10 sales of up to 0.08 can need 0.8. Like a real
  // wash trader, it recycles: each sale pays it back, so after 5 sales it re-funds its buyers and the same run
  // label is extended to 10 (the first 5 are skipped as already paid).
  const wash1 = salesSummary((await demoOk("sales", ["--network", "fork", "--merchant", "wash", "--count", "5", "--run", "fork-wash"], env)).stdout);
  await demoOk("wash-setup", ["--network", "fork"], env);
  const wash2 = salesSummary((await demoOk("sales", ["--network", "fork", "--merchant", "wash", "--count", "10", "--run", "fork-wash"], env)).stdout);
  salesOut.good = salesSummary(good.stdout);
  salesOut.wash = { made: wash1.made + wash2.made, skipped: wash2.skipped - wash1.made, failed: wash1.failed + wash2.failed };
  // anvil mines only on transactions; mine past CONFIRMATIONS so the last sale is under the safe head.
  await rpc(fork.url, "anvil_mine", ["0x3"]);
  pub = createPublicClient({ transport: http(fork.url) });
});

afterAll(async () => {
  await fork?.stop();
});

describe("Fork integration", () => {
  it("indexes every Paid event exactly, and finds funding edges for merchant-wash only", async () => {
    expect(salesOut).toEqual({ good: { made: 20, skipped: 0, failed: 0 }, wash: { made: 10, skipped: 0, failed: 0 } });

    const store = new SqliteStore(tmpDb());
    const client = new RpcClient(viemReader(fork.url));
    const indexer = new Indexer(client, store, aheadStreams(dep, LOOKBACK));
    const t0 = Date.now();
    let backfill: { ms: number; calls: number; attempts: number; chunks: number } | undefined;
    indexer.start();
    try {
      for (;;) {
        await new Promise((r) => setTimeout(r, 500));
        const h = indexer.health();
        if (!backfill && h.cursors.tusd8 !== undefined && h.cursors.tusd8 >= Number(dep.deployBlock)) {
          backfill = { ms: Date.now() - t0, calls: client.totalCalls, attempts: client.attempts, chunks: client.calls.eth_getLogs ?? 0 };
        }
        if (h.status === "ok" && h.lag === 0) break;
        if (Date.now() - t0 > 800_000) throw new Error(`indexer did not catch up: ${JSON.stringify(h)}`);
      }
    } finally {
      await indexer.stop();
    }
    const total = { ms: Date.now() - t0, calls: { ...client.calls }, attempts: client.attempts };

    const safeHead = BigInt(indexer.health().safeHead!);
    const chainPaid = await getLogsChunked(pub, {
      address: dep.checkout,
      event: aheadCheckoutAbi.find((e) => e.type === "event" && e.name === "Paid")! as never,
      fromBlock: dep.deployBlock,
      toBlock: safeHead,
    });
    const indexed = [...(await salesFor(store, goodMerchant, 0, 2 ** 40)), ...(await salesFor(store, washMerchant, 0, 2 ** 40))];
    const n = (await store.query<{ n: number }>("SELECT count(*) AS n FROM sales"))[0]!.n;

    expect(chainPaid).toHaveLength(30);
    expect(n).toBe(chainPaid.length);
    expect(indexed).toHaveLength(chainPaid.length);
    const byKey = new Map(indexed.map((s) => [`${s.txHash}:${s.logIndex}`, s]));
    for (const e of chainPaid as unknown as { transactionHash: string; logIndex: number; args: { amount: bigint; holdback: bigint; payer: string; merchant: string } }[]) {
      const s = byKey.get(`${e.transactionHash.toLowerCase()}:${e.logIndex}`);
      expect(s, `Paid ${e.transactionHash}:${e.logIndex} not indexed`).toBeDefined();
      expect(s!.amount).toBe(e.args.amount.toString());
      expect(s!.holdback).toBe(e.args.holdback.toString());
      expect(s!.payer).toBe(e.args.payer.toLowerCase());
      expect(s!.merchant).toBe(e.args.merchant.toLowerCase());
    }

    const washEdges = await fundingEdges(store, washMerchant, 0);
    const goodEdges = await fundingEdges(store, goodMerchant, 0);
    expect(washEdges.length).toBeGreaterThan(0);
    expect(new Set(washEdges.map((e) => e.to))).toEqual(new Set(washBuyers));
    expect(goodEdges).toEqual([]);

    const report = {
      deployBlock: dep.deployBlock.toString(),
      transferStart: (dep.deployBlock - BigInt(LOOKBACK)).toString(),
      safeHead: safeHead.toString(),
      paidOnChain: chainPaid.length,
      salesIndexed: n,
      edges: { wash: washEdges.length, good: goodEdges.length },
      transfersIndexed: (await store.query<{ n: number }>("SELECT count(*) AS n FROM transfers"))[0]!.n,
      backfill,
      total,
    };
    console.log("FORK_REPORT " + JSON.stringify(report));
    if (process.env.FORK_REPORT) writeFileSync(process.env.FORK_REPORT, JSON.stringify(report, null, 2));
    await store.close();
  });
});
