import { readFileSync } from "node:fs";
import { aheadCheckoutAbi, erc20Abi } from "@aevum-kit/aevum";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPublicClient, http, parseEventLogs, type Address, type PublicClient } from "viem";
import { utcDate } from "../../src/demo/lib/actions";
import { orderIdFor } from "../../src/demo/lib/sales";
import { demo, demoOk, makeDeploy, salesSummary, startAnvil, tmpWalletPath, type Anvil, type DeployOut } from "../helpers/anvil";

let anvil: Anvil;
let dep: DeployOut;
let env: Record<string, string>;
let pub: PublicClient;
let w: { wallets: Record<string, { address: Address }> };

beforeAll(async () => {
  anvil = await startAnvil();
  const walletsPath = tmpWalletPath();
  env = { AHEAD_WALLETS: walletsPath, LOCAL_RPC: anvil.url };
  await demoOk("wallets", [], env);
  w = JSON.parse(readFileSync(walletsPath, "utf8"));
  dep = await makeDeploy("deploy-local", { LOCAL_RPC: anvil.url, AGENT_ADDRESS: w.wallets.agent!.address });
  Object.assign(env, { CHECKOUT_ADDRESS: dep.checkout, POOL_ADDRESS: dep.pool, TOKEN_ADDRESS: dep.token });
  pub = createPublicClient({ transport: http(anvil.url) });
});
afterAll(async () => {
  await anvil?.stop();
});

const bal = (a: Address) => pub.readContract({ address: dep.token, abi: erc20Abi, functionName: "balanceOf", args: [a] });

describe("Lean funding plan (on chain)", () => {
  it("demo:fund --plan lean gives each buyer 0.15, merchant-wash 0.3 and the lender no tUSD8", async () => {
    const r = await demoOk("fund", ["--network", "local", "--plan", "lean"], env);
    expect(r.stdout).toContain("plan lean");
    for (let i = 1; i <= 6; i++) expect(await bal(w.wallets[`buyer-${i}`]!.address)).toBe(150_000n);
    expect(await bal(w.wallets["merchant-wash"]!.address)).toBe(300_000n);
    expect(await bal(w.wallets.lender!.address)).toBe(0n);
    expect(await pub.getBalance({ address: w.wallets.relayer!.address })).toBeGreaterThan(0n);
    // Re-running sends no more tUSD8. Only treasury's gas is topped back up by what its six transfers spent.
    const again = await demoOk("fund", ["--network", "local", "--plan", "lean"], env);
    expect(again.stdout).toMatch(/total\s+0 tUSD8/);
    const gasLine = again.stdout.split("\n").filter((l) => /^\s+(treasury|merchant-wash|relayer|merchant-good|lender)\s+0x/.test(l));
    for (const l of gasLine) {
      const gas = Number(l.trim().split(/\s+/)[4]);
      if (l.trim().startsWith("treasury")) expect(gas).toBeLessThan(0.001);
      else expect(gas).toBe(0);
    }
    for (let i = 1; i <= 6; i++) expect(await bal(w.wallets[`buyer-${i}`]!.address)).toBe(150_000n);
  });
});

describe("Daily run", () => {
  it("demo:daily sells under good-<date>-a then recycles; a second run the same day uses -b", async () => {
    await demoOk("register", ["--network", "local"], env);
    const date = utcDate();
    const first = await demoOk("daily", ["--network", "local", "--count", "4"], env);
    expect(first.stdout).toContain(`run "good-${date}-a"`);
    expect(salesSummary(first.stdout)).toEqual({ made: 4, skipped: 0, failed: 0 });
    expect(first.stdout).toContain("merchant-good -> treasury");
    expect(await bal(w.wallets["merchant-good"]!.address)).toBe(0n); // swept

    const second = await demoOk("daily", ["--network", "local", "--count", "3"], env);
    expect(second.stdout).toContain(`run "good-${date}-b"`);
    expect(salesSummary(second.stdout)).toEqual({ made: 3, skipped: 0, failed: 0 });

    const logs = await pub.getLogs({ address: dep.checkout, fromBlock: 0n, toBlock: "latest" });
    const paid = parseEventLogs({ abi: aheadCheckoutAbi, logs, eventName: "Paid" });
    expect(paid).toHaveLength(7);
    const ids = new Set(paid.map((p) => p.args.orderId));
    expect(ids.has(orderIdFor(`good-${date}-a`, 3))).toBe(true);
    expect(ids.has(orderIdFor(`good-${date}-b`, 2))).toBe(true);
    // Recycle keeps all six buyers funded, so payers stay spread.
    const buyerBals = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => bal(w.wallets[`buyer-${i}`]!.address)));
    for (const b of buyerBals) expect(b).toBeGreaterThan(0n);
  });

  it("has the same caps as demo:sales: --count 101 is rejected before anything is sent", async () => {
    const r = await demo("daily", ["--network", "local", "--count", "101"], env);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--count must be a whole number from 1 to 100");
  });
});
