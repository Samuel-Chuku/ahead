import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Sale, TierRow } from "./agent.ts";
import { examplePlan, examplePrincipal, frameAt, realPlan, SOURCES } from "./landing.ts";
import { DAY, type TicketModel } from "./ticket.ts";

const M = "0x93abb2b23159f3180257bea2e35a46bae18574d7";
const T0 = Date.UTC(2026, 10, 30, 12) / 1000;
const B: TierRow = { tier: "B", minSales: 20, minDays: 4, feeBps: 900, holdbackBps: 1500, termDays: 45 };

/** Newest first, as the agent returns them. */
const sales = (amounts: bigint[]): Sale[] =>
  amounts
    .map((a, i) => ({ orderId: `0xo${i}`, payer: "0xp", amount: String(a), holdback: "0", blockNumber: 100 + i, blockTime: T0 + i * 3600, txHash: `0xt${i}`, logIndex: 0 }))
    .reverse();

describe("example principal", () => {
  it("is the tier's share of organic volume, rounded down to 0.01 tUSD8", () => {
    assert.equal(examplePrincipal(2_071_608n, "B"), 310_000n); // 15% of 2.071608 = 0.3107 -> 0.31
    assert.equal(examplePrincipal(2_071_608n, "A"), 410_000n);
    assert.equal(examplePrincipal(2_071_608n, "C"), 200_000n);
  });
  it("is null under the agent's 0.05 tUSD8 minimum", () => {
    assert.equal(examplePrincipal(330_000n, "B"), null); // 0.0495
    assert.equal(examplePrincipal(340_000n, "B"), 50_000n);
  });
});

describe("example plan", () => {
  it("replays real sales oldest first, each repaying its holdback", () => {
    const plan = examplePlan(M, sales([1_000_000n, 1_000_000n, 1_000_000n]), "B", B)!;
    assert.equal(plan.kind, "example");
    assert.equal(plan.base.principal, 450_000n);
    assert.equal(plan.base.owed, 490_500n); // + 9% fee
    assert.deepEqual(plan.steps.map((s) => s.txHash), ["0xt0", "0xt1", "0xt2"]);
    assert.deepEqual(plan.steps.map((s) => s.amount), [150_000n, 150_000n, 150_000n]);
    assert.equal(plan.final.state, "active");
    assert.equal(plan.final.repaid, 450_000n);
    assert.equal(plan.final.acceptedAt, T0);
    assert.equal(plan.final.dueAt, T0 + 45 * DAY);
  });
  it("never repays more than is owed, and stops at the sale that closes it", () => {
    const plan = examplePlan(M, sales(Array(10).fill(1_000_000n)), "C", { ...B, tier: "C", feeBps: 1200, holdbackBps: 2000 })!;
    // 10% of 10.0 = 1.00 principal, 1.12 owed, 0.20 per sale: 5 full sales and 0.12 from the sixth.
    assert.equal(plan.steps.length, 6);
    assert.equal(plan.steps[5]!.amount, 120_000n);
    assert.equal(plan.final.repaid, plan.final.owed);
    assert.equal(plan.final.state, "repaid");
    assert.equal(plan.final.closed?.txHash, "0xt5");
  });
  it("skips dust sales, which don't count as sales", () => {
    const plan = examplePlan(M, sales([1_000_000n, 9_999n, 1_000_000n, 1_000_000n]), "B", B)!;
    assert.deepEqual(plan.steps.map((s) => s.txHash), ["0xt0", "0xt2", "0xt3"]);
  });
  it("is null with no sales or too little volume", () => {
    assert.equal(examplePlan(M, [], "B", B), null);
    assert.equal(examplePlan(M, sales([100_000n]), "B", B), null);
  });
  it("starts as an offer with nothing repaid", () => {
    const plan = examplePlan(M, sales([1_000_000n, 1_000_000n, 1_000_000n]), "B", B)!;
    assert.equal(plan.base.state, "offer");
    assert.equal(plan.base.repaid, 0n);
    assert.equal(plan.base.repayments.length, 0);
  });
});

describe("frames", () => {
  const plan = examplePlan(M, sales([1_000_000n, 1_000_000n, 1_000_000n]), "B", B)!;
  it("each frame repays exactly the steps played so far", () => {
    assert.equal(frameAt(plan, 0).repaid, 0n);
    assert.equal(frameAt(plan, 0).state, "active");
    assert.equal(frameAt(plan, 2).repaid, 300_000n);
    assert.equal(frameAt(plan, 2).repayments.length, 2);
  });
  it("the last frame is the plan's final ticket", () => {
    assert.equal(frameAt(plan, 3), plan.final);
    assert.equal(frameAt(plan, 99), plan.final);
  });
  it("a real advance replays its own repayments and ends where it stands", () => {
    const final: TicketModel = { ...plan.final, state: "repaid", advanceId: "1", acceptTxHash: "0xa" };
    const real = realPlan(final);
    assert.equal(real.kind, "real");
    assert.equal(real.base.state, "offer");
    assert.equal(real.base.repaid, 0n);
    assert.equal(real.steps, final.repayments);
    assert.equal(frameAt(real, real.steps.length).state, "repaid");
  });
});

describe("sources", () => {
  it("are numbered 1..n in order, each with an https link", () => {
    SOURCES.forEach((s, i) => {
      assert.equal(s.n, i + 1);
      assert.match(s.url, /^https:\/\//);
    });
  });
});
