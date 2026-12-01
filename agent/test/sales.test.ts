import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { amountFor, MAX_SALES_PER_RUN, orderIdFor, runSales, validateSalesOptions, type PayArgs, type SalesChain } from "../src/demo/lib/sales";

const MERCHANT: Address = "0x00000000000000000000000000000000000000aa";

/** A fake checkout that records submissions and a fake clock that only moves when the script sleeps. */
function fakes(balance = 10n ** 12n) {
  let t = 1_000_000;
  const paid = new Set<string>();
  const submits: { at: number; args: PayArgs }[] = [];
  const chain: SalesChain = {
    chainId: 31337,
    token: "0x00000000000000000000000000000000000000bb",
    checkout: "0x00000000000000000000000000000000000000cc",
    orderPaid: async (_m, id) => paid.has(id),
    balanceOf: async () => balance,
    submit: async (a) => {
      submits.push({ at: t, args: a });
      paid.add(a.orderId);
      t += 120; // a fast chain: the receipt comes back in 120 ms
      return `0x${submits.length.toString(16).padStart(64, "0")}` as Hex;
    },
  };
  return {
    chain,
    paid,
    submits,
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
  };
}
const buyers = () => [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(generatePrivateKey())];
const opts = { min: "0.02", max: "0.08" };

describe("Sales script caps", () => {
  it("--count 101 is rejected (and 0, and fractions); 100 is allowed", () => {
    expect(MAX_SALES_PER_RUN).toBe(100);
    for (const count of [101, 0, -1, 2.5, Number.NaN]) {
      expect(() => validateSalesOptions({ ...opts, count, run: "r" })).toThrow("--count");
    }
    expect(() => validateSalesOptions({ ...opts, count: 100, run: "r" })).not.toThrow();
  });

  it("the CLI rejects --count 101 before touching the chain or the wallet file", () => {
    const r = spawnSync(
      "pnpm",
      ["exec", "tsx", "src/demo/sales.ts", "--merchant", "good", "--count", "101", "--run", "x", "--network", "local"],
      { encoding: "utf8", env: { ...process.env, AHEAD_WALLETS: "/nonexistent/wallets.json", LOCAL_RPC: "http://127.0.0.1:1" } },
    );
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--count must be a whole number from 1 to 100");
  });

  it("runSales itself refuses 101 and submits nothing", async () => {
    const f = fakes();
    await expect(runSales({ ...opts, count: 101, run: "r" }, { chain: f.chain, merchant: MERCHANT, buyers: buyers(), now: f.now, sleep: f.sleep })).rejects.toThrow("--count");
    expect(f.submits).toHaveLength(0);
  });

  it("the rate stays at 1 per second or slower", async () => {
    const f = fakes();
    const s = await runSales({ ...opts, count: 30, run: "rate" }, { chain: f.chain, merchant: MERCHANT, buyers: buyers(), now: f.now, sleep: f.sleep });
    expect(s.made).toHaveLength(30);
    for (let i = 1; i < f.submits.length; i++) {
      expect(f.submits[i]!.at - f.submits[i - 1]!.at).toBeGreaterThanOrEqual(1000);
    }
  });

  it("a buyer whose balance is too low is skipped; with no buyer able to pay, the sale is skipped", async () => {
    const f = fakes();
    const [rich, poor] = buyers();
    f.chain.balanceOf = async (who) => (who === rich!.address ? 50_000n : 0n); // 0.05 tUSD8 vs nothing
    const s = await runSales({ min: "0.03", max: "0.03", count: 3, run: "bal" }, { chain: f.chain, merchant: MERCHANT, buyers: [poor!, rich!], now: f.now, sleep: f.sleep });
    expect(s.made.map((m) => m.buyer)).toEqual([rich!.address]); // first sale moves to the rich buyer
    expect(s.skipped.map((x) => x.reason)).toEqual(["no buyer with enough balance", "no buyer with enough balance"]);
  });

  it("orderId and amount depend only on (run label, index), and the amount stays within [min, max]", () => {
    expect(orderIdFor("a", 3)).toBe(orderIdFor("a", 3));
    expect(orderIdFor("a", 3)).not.toBe(orderIdFor("b", 3));
    for (let i = 0; i < 200; i++) {
      const a = amountFor(orderIdFor("x", i), 20_000n, 80_000n);
      expect(a >= 20_000n && a <= 80_000n).toBe(true);
    }
  });
});

describe("Sales authorization window", () => {
  it("starts from chain time, so a machine clock behind the chain cannot make signatures arrive expired", async () => {
    const f = fakes();
    const chainNow = Math.floor(f.now() / 1000) + 9 * 86_400; // the chain is 9 days ahead of this machine
    f.chain.chainTime = async () => chainNow;
    await runSales({ ...opts, count: 2, run: "clock" }, { chain: f.chain, merchant: MERCHANT, buyers: buyers(), now: f.now, sleep: f.sleep });
    for (const s of f.submits) expect(s.args.validBefore).toBe(BigInt(chainNow + 600));
  });
});
