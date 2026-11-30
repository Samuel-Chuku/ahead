import { readFileSync } from "node:fs";
import { aheadCheckoutAbi, erc20Abi } from "@aevum-kit/aevum";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPublicClient, http, parseEventLogs, type Address, type PublicClient } from "viem";
import { demo, demoOk, makeDeploy, salesSummary, startAnvil, tmpWalletPath, type Anvil, type DeployOut } from "../helpers/anvil";

let anvil: Anvil;
let dep: DeployOut;
let env: Record<string, string>;
let pub: PublicClient;
let buyers: Address[];

beforeAll(async () => {
  anvil = await startAnvil();
  const walletsPath = tmpWalletPath();
  env = { AHEAD_WALLETS: walletsPath, LOCAL_RPC: anvil.url };
  await demoOk("wallets", [], env);
  const w = JSON.parse(readFileSync(walletsPath, "utf8"));
  dep = await makeDeploy("deploy-local", { LOCAL_RPC: anvil.url, AGENT_ADDRESS: w.wallets.agent.address });
  Object.assign(env, { CHECKOUT_ADDRESS: dep.checkout, POOL_ADDRESS: dep.pool, TOKEN_ADDRESS: dep.token });
  await demoOk("fund", ["--network", "local"], env);
  await demoOk("register", ["--network", "local"], env);
  pub = createPublicClient({ transport: http(anvil.url) });
  buyers = [1, 2, 3, 4, 5, 6].map((i) => w.wallets[`buyer-${i}`].address);
});
afterAll(async () => {
  await anvil?.stop();
});

async function paidEvents() {
  const logs = await pub.getLogs({ address: dep.checkout, fromBlock: 0n, toBlock: "latest" });
  return parseEventLogs({ abi: aheadCheckoutAbi, logs, eventName: "Paid" });
}
async function buyerTotal(): Promise<bigint> {
  const b = await Promise.all(buyers.map((a) => pub.readContract({ address: dep.token, abi: erc20Abi, functionName: "balanceOf", args: [a] })));
  return b.reduce((x, y) => x + y, 0n);
}

describe("Sales script idempotency", () => {
  it("running demo:sales twice with the same --run label makes no duplicate payments", async () => {
    const args = ["--network", "local", "--merchant", "good", "--count", "5", "--run", "idem-1"];
    const before = await buyerTotal();

    const first = await demoOk("sales", args, env);
    expect(salesSummary(first.stdout)).toEqual({ made: 5, skipped: 0, failed: 0 });
    const paid1 = await paidEvents();
    expect(paid1).toHaveLength(5);
    const spent = paid1.reduce((a, e) => a + e.args.amount, 0n);
    expect(before - (await buyerTotal())).toBe(spent);
    // 5 sales at 1 per second take at least 4 s between the first and last submission.
    expect(first.ms).toBeGreaterThanOrEqual(4000);

    const second = await demoOk("sales", args, env);
    expect(salesSummary(second.stdout)).toEqual({ made: 0, skipped: 5, failed: 0 });
    expect(await paidEvents()).toHaveLength(5);
    expect(before - (await buyerTotal())).toBe(spent);

    // Extending the same label only adds the new indexes.
    const third = await demoOk("sales", ["--network", "local", "--merchant", "good", "--count", "7", "--run", "idem-1"], env);
    expect(salesSummary(third.stdout)).toEqual({ made: 2, skipped: 5, failed: 0 });
    const paid3 = await paidEvents();
    expect(paid3).toHaveLength(7);
    expect(new Set(paid3.map((e) => e.args.orderId)).size).toBe(7);
  });

  it("a different label makes new orders", async () => {
    const r = await demoOk("sales", ["--network", "local", "--merchant", "good", "--count", "2", "--run", "idem-2"], env);
    expect(salesSummary(r.stdout)).toEqual({ made: 2, skipped: 0, failed: 0 });
  });
});

describe("Sales script caps (on chain)", () => {
  it("--count 101 is rejected and nothing is paid", async () => {
    const before = (await paidEvents()).length;
    const r = await demo("sales", ["--network", "local", "--merchant", "good", "--count", "101", "--run", "cap"], env);
    expect(r.status).toBe(2);
    expect((await paidEvents()).length).toBe(before);
  });
});

describe("Sales script gas price", () => {
  it("gas price does not compound across a run (no +20% per transaction)", async () => {
    const r = await demoOk("sales", ["--network", "local", "--merchant", "good", "--count", "12", "--run", "gas-1"], env);
    expect(salesSummary(r.stdout).made).toBe(12);
    const hashes = [...r.stdout.matchAll(/made +#\d+ \S+ tUSD8 +(0x[0-9a-f]{64})/g)].map((m) => m[1] as `0x${string}`);
    expect(hashes).toHaveLength(12);
    const prices = await Promise.all(hashes.map(async (hash) => (await pub.getTransactionReceipt({ hash })).effectiveGasPrice));
    // With viem's default 1.2x markup, anvil's suggestion compounds: the 12th sale would pay ~7x the 1st.
    expect(prices.at(-1)! * 10n).toBeLessThanOrEqual(prices[0]! * 11n);
  });
});
