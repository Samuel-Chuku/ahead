import { describe, expect, it } from "vitest";
import { parseEther } from "viem";
import { dailyLabel, utcDate } from "../src/demo/lib/actions";
import { usd } from "../src/demo/lib/common";
import { allocate, PLANS, spreadEvenly } from "../src/demo/lib/plan";
import { orderIdFor } from "../src/demo/lib/sales";

const need = (to: string, t: string, g: string) => ({ to: to as never, tusd8: usd(t), gas: parseEther(g) });

describe("Lean funding plan", () => {
  it("is the brief's plan: buyers 0.15 each via treasury first, then merchant-wash 0.3, lender 0", () => {
    const lean = PLANS.lean;
    expect(lean.buyerTusd8).toBe("0.15");
    expect(lean.budgeted).toBe(true);
    expect(lean.legs.map((l) => [l.to, l.tusd8])).toEqual([
      ["treasury", "0.9"],
      ["merchant-wash", "0.3"],
      ["relayer", "0"],
      ["merchant-good", "0"],
      ["lender", "0"],
    ]);
    expect(PLANS.full.budgeted).toBe(false); // the full plan is unchanged and stays the default
  });

  it("funds only what the deployer can cover, in order, and reports the rest as owed", () => {
    const missing = [need("treasury", "0.9", "0.05"), need("merchant-wash", "0.3", "0.05"), need("relayer", "0", "0.5")];
    const { send, owed } = allocate(missing, { tusd8: usd("1.0"), gas: parseEther("10") });
    expect(send.map((s) => s.tusd8)).toEqual([usd("0.9"), usd("0.1"), 0n]);
    expect(owed.map((s) => s.tusd8)).toEqual([0n, usd("0.2"), 0n]);
    expect(send.reduce((a, s) => a + s.tusd8, 0n)).toBe(usd("1.0"));
  });

  it("with 1.99 tUSD8 (tonight's balance) the whole lean plan is covered and nothing is owed", () => {
    const missing = [need("treasury", "0.9", "0.05"), need("merchant-wash", "0.3", "0.05")];
    const { send, owed } = allocate(missing, { tusd8: usd("1.99"), gas: parseEther("9.8") });
    expect(send).toEqual(missing);
    expect(owed.every((o) => o.tusd8 === 0n && o.gas === 0n)).toBe(true);
  });

  it("an empty budget sends nothing; no budget (fork, local) sends everything", () => {
    const missing = [need("treasury", "0.9", "0.05")];
    expect(allocate(missing, { tusd8: 0n, gas: 0n }).send[0]).toEqual(need("treasury", "0", "0"));
    expect(allocate(missing).send).toEqual(missing);
  });
});

describe("Even recycle", () => {
  it("brings the poorest buyers up first to one level, never above the cap, never spending more than it has", () => {
    const buyers = [
      { to: "buyer-1" as never, balance: usd("0.20") },
      { to: "buyer-2" as never, balance: usd("0.01") },
      { to: "buyer-3" as never, balance: usd("0.05") },
    ];
    const plan = spreadEvenly(usd("0.10"), buyers, usd("0.3"));
    expect(plan.map((p) => p.to)).toEqual(["buyer-2", "buyer-3"]); // buyer-1 is already above the level
    const spent = plan.reduce((a, p) => a + p.amount, 0n);
    expect(spent).toBeLessThanOrEqual(usd("0.10"));
    const after = buyers.map((b) => b.balance + (plan.find((p) => p.to === b.to)?.amount ?? 0n));
    expect(after[1]).toBe(after[2]); // the two poorest end level
    expect(after[1]! - usd("0.08")).toBeLessThanOrEqual(1n); // (0.10 + 0.06) / 2 = 0.08
  });

  it("caps at the target level when the treasury has plenty", () => {
    const plan = spreadEvenly(usd("5"), [{ to: "buyer-1" as never, balance: usd("0.1") }], usd("0.3"));
    expect(plan).toEqual([{ to: "buyer-1", amount: usd("0.2") }]);
  });
});

describe("Daily run label", () => {
  it("uses good-<UTC date>-a, then -b once a run has started that day", async () => {
    expect(utcDate(Date.UTC(2026, 11, 1, 23, 59))).toBe("2026-12-01");
    const paid = new Set<string>();
    const isPaid = async (id: string) => paid.has(id);
    expect(await dailyLabel(isPaid, "2026-12-01")).toBe("good-2026-12-01-a");
    paid.add(orderIdFor("good-2026-12-01-a", 0));
    expect(await dailyLabel(isPaid, "2026-12-01")).toBe("good-2026-12-01-b");
    expect(await dailyLabel(isPaid, "2026-12-02")).toBe("good-2026-12-02-a");
  });
});

describe("Aevum write guard", () => {
  it("every demo script needs --yes to send to Aevum testnet (44005); local chains and the fork need nothing", async () => {
    const { writesAllowed, assertCanWrite } = await import("../src/demo/lib/common");
    expect(writesAllowed(44005, false)).toBe(false);
    expect(writesAllowed(44005, true)).toBe(true);
    expect(writesAllowed(440050, false)).toBe(true);
    expect(writesAllowed(31337, false)).toBe(true);
    expect(() => assertCanWrite({ canWrite: false } as never, "demo:deposit")).toThrow("Re-run with --yes");
    expect(() => assertCanWrite({ canWrite: true } as never, "demo:deposit")).not.toThrow();
  });
});
