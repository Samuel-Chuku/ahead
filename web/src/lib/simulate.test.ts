import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DAILY_RANGE, dailyAverage, DEFAULT_TIERS, estimatedAdvance, PRINCIPAL_RANGE, simulate, snap } from "./simulate.ts";

const B = DEFAULT_TIERS[1];

describe("the repayment simulator", () => {
  it("matches advance #1: 0.31 at tier B owes 0.3379", () => {
    const r = simulate(310_000n, B, 500_000n);
    assert.equal(r.fee, 27_900n);
    assert.equal(r.owed, 337_900n);
    assert.equal(r.perDay, 75_000n); // 15% of 0.50 a day
    assert.equal(r.days, 5); // 0.3379 / 0.075 = 4.5, rounded up to whole days
    assert.equal(r.withinTerm, true);
    assert.equal(r.behind, false);
  });

  it("halving sales doubles the time, never misses a payment", () => {
    const r = simulate(1_000_000n, B, 100_000n);
    assert.equal(r.perDay, 15_000n);
    assert.equal(r.days, 73); // 1.09 / 0.015
    assert.equal(r.daysAtHalf, 146); // 1.09 / 0.0075 (7_500 a day)
    assert.equal(r.withinTerm, false);
  });

  it("flags behind exactly when the pace is under half the expected pace", () => {
    // owed 1.09 over 45 days: expected 0.024222 a day, half is 0.012111.
    assert.equal(simulate(1_000_000n, B, 80_000n).behind, true); // 0.012 a day
    assert.equal(simulate(1_000_000n, B, 81_000n).behind, false); // 0.01215 a day
  });

  it("never divides by zero", () => {
    const r = simulate(310_000n, B, 0n);
    assert.equal(r.days, Infinity);
    assert.equal(r.behind, true);
  });
});

describe("defaults from a shop's sales", () => {
  it("averages over active days, not calendar days", () => {
    assert.equal(dailyAverage(4_254_524n, 4), 1_063_631n);
    assert.equal(dailyAverage(0n, 0), null);
  });
  it("estimates the advance like the agent: 20% of volume times the tier multiplier", () => {
    assert.equal(estimatedAdvance(4_254_524n, "B"), 638_178n);
    assert.equal(estimatedAdvance(4_254_524n, "A"), 850_904n);
  });
  it("snaps to the sliders' ranges and steps", () => {
    assert.equal(snap(638_178n, PRINCIPAL_RANGE), 640_000n);
    assert.equal(snap(9_000_000n, PRINCIPAL_RANGE), 1_500_000n);
    assert.equal(snap(1_063_631n, DAILY_RANGE), 1_050_000n);
    assert.equal(snap(1n, DAILY_RANGE), 50_000n);
  });
});
