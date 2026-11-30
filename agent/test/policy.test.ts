import { describe, expect, it } from "vitest";
import type { Features } from "../src/underwriter/features";
import { decide, DECLINE_REASONS, principalCap, PRINCIPAL_STEP, type PoolState } from "../src/underwriter/policy";

const usd = (s: string) => BigInt(Math.round(Number(s) * 1e6));

/** A healthy tier-A merchant: 45 sales over 8 days, 6 payers, 5 tUSD8 organic. */
function feat(over: Partial<Features> = {}): Features {
  return {
    merchant: "0x0000000000000000000000000000000000000111",
    asOfTime: 1_800_000_000,
    asOfBlock: 1,
    volume30: usd("5").toString(),
    volume7: usd("2").toString(),
    count30: 45,
    count7: 15,
    payers30: 6,
    topPayerShareBps: 2_000,
    activeDays30: 8,
    washVolume30: "0",
    washShareBps: 0,
    organic30: usd("5").toString(),
    writtenOff: false,
    delinquentThenClosed: false,
    ...over,
  };
}

/** The pool's default limits (design doc 2.2) with plenty of idle cash. */
function pool(over: Partial<PoolState> = {}, limits: Partial<PoolState["limits"]> = {}): PoolState {
  return {
    limits: {
      maxPerMerchant: usd("1.5"),
      maxExposure: usd("2.5"),
      dailyCap: usd("2"),
      minFeeBps: 300,
      maxFeeBps: 1200,
      minHoldbackBps: 500,
      maxHoldbackBps: 2500,
      minTermDays: 7,
      maxTermDays: 90,
      ...limits,
    },
    idleCash: usd("2.5"),
    outstandingPrincipal: 0n,
    dailyOriginatedToday: 0n,
    advanceStatus: 0,
    ...over,
  };
}

const reasons = (f: Features, p = pool()) => {
  const d = decide(f, p);
  return d.decision === "decline" ? d.reasons : [];
};

describe("Declines", () => {
  it("each decline reason, on its own, gives exactly that reason", () => {
    expect(reasons(feat({ writtenOff: true }))).toEqual(["written_off"]);
    expect(reasons(feat(), pool({ advanceStatus: 4 }))).toEqual(["written_off"]);
    expect(reasons(feat(), pool({ advanceStatus: 1 }))).toEqual(["advance_exists"]);
    expect(reasons(feat(), pool({ advanceStatus: 3 }))).toEqual(["advance_exists"]);
    expect(reasons(feat({ washShareBps: 3_001, washVolume30: "1" }))).toEqual(["wash_share"]);
    expect(reasons(feat({ count30: 9 }))).toEqual(["too_few_sales"]);
    expect(reasons(feat({ payers30: 4 }))).toEqual(["too_few_payers"]);
    expect(reasons(feat({ topPayerShareBps: 5_001 }))).toEqual(["payer_concentration"]);
    expect(reasons(feat({ activeDays30: 1, count30: 12 }))).toEqual(["insufficient_history"]);
    expect(reasons(feat({ count30: 12, activeDays30: 2, delinquentThenClosed: true }))).toEqual(["prior_delinquency"]);
    expect(reasons(feat({ organic30: usd("0.2").toString() }))).toEqual(["volume_too_low"]);
    expect(reasons(feat(), pool({ idleCash: usd("0.04") }))).toEqual(["pool_capacity"]);
  });

  it("the floors are strict at the boundary: exactly 10 sales, 5 payers, 50% top share and 30% wash pass", () => {
    expect(decide(feat({ count30: 10, activeDays30: 2, payers30: 5, topPayerShareBps: 5_000, washShareBps: 3_000 }), pool()).decision).toBe("offer");
  });

  it("several reasons come back in priority order, with wash_share ahead of the count floors", () => {
    // The demo wash merchant: 2 buyers, both funded by it, so it also fails payers and concentration.
    expect(reasons(feat({ washShareBps: 10_000, payers30: 2, topPayerShareBps: 6_000 }))).toEqual([
      "wash_share",
      "too_few_payers",
      "payer_concentration",
    ]);
    expect(reasons(feat({ writtenOff: true, count30: 3 }), pool({ advanceStatus: 1 }))).toEqual(["written_off", "advance_exists", "too_few_sales"]);
    expect(DECLINE_REASONS.indexOf("wash_share")).toBeLessThan(DECLINE_REASONS.indexOf("too_few_sales"));
  });

  it("Repaid and None advances do not block a new offer", () => {
    expect(decide(feat(), pool({ advanceStatus: 0 })).decision).toBe("offer");
    expect(decide(feat(), pool({ advanceStatus: 2 })).decision).toBe("offer");
  });
});

describe("Tiers", () => {
  const tier = (count30: number, activeDays30: number, h = false) => {
    const d = decide(feat({ count30, activeDays30, delinquentThenClosed: h }), pool());
    return d.decision === "offer" ? d.tier : d.reasons[0];
  };

  it("count met but active days short drops a tier", () => {
    expect(tier(45, 8)).toBe("A");
    expect(tier(45, 6)).toBe("B"); // 45 sales but only 6 days
    expect(tier(45, 3)).toBe("C");
    expect(tier(45, 1)).toBe("insufficient_history"); // a one-day burst
  });

  it("boundary values on both sides of each threshold", () => {
    expect(tier(40, 7)).toBe("A");
    expect(tier(39, 7)).toBe("B");
    expect(tier(40, 6)).toBe("B");
    expect(tier(20, 4)).toBe("B");
    expect(tier(19, 4)).toBe("C");
    expect(tier(20, 3)).toBe("C");
    expect(tier(10, 2)).toBe("C");
    expect(tier(10, 1)).toBe("insufficient_history");
  });

  it("a past delinquency that closed drops one tier, and from C declines (P4)", () => {
    expect(tier(45, 8, true)).toBe("B");
    expect(tier(25, 5, true)).toBe("C");
    expect(tier(12, 2, true)).toBe("prior_delinquency");
  });

  it("each tier gets its terms from the table", () => {
    const t = (c: number, d: number) => {
      const x = decide(feat({ count30: c, activeDays30: d }), pool());
      return x.decision === "offer" ? [x.terms.feeBps, x.terms.holdbackBps, x.terms.termDays] : x.reasons;
    };
    expect(t(45, 8)).toEqual([600, 1000, 60]);
    expect(t(25, 5)).toEqual([900, 1500, 45]);
    expect(t(12, 2)).toEqual([1200, 2000, 30]);
  });
});

describe("Principal caps", () => {
  const offer = (f: Features, p: PoolState) => {
    const d = decide(f, p);
    if (d.decision !== "offer") throw new Error(`declined: ${d.reasons}`);
    return d;
  };

  it("each of the five bounds can be the binding one", () => {
    // volume: 20% x 5 x 1.0 = 1.0
    expect(offer(feat(), pool())).toMatchObject({ binding: "volume", terms: { principal: usd("1") } });
    // maxPerMerchant 1.5 < 20% x 10 = 2.0
    expect(offer(feat({ organic30: usd("10").toString() }), pool())).toMatchObject({ binding: "maxPerMerchant", terms: { principal: usd("1.5") } });
    // idleCash 0.7
    expect(offer(feat(), pool({ idleCash: usd("0.7") }))).toMatchObject({ binding: "idleCash", terms: { principal: usd("0.7") } });
    // exposure: 2.5 - 2.1 = 0.4
    expect(offer(feat(), pool({ outstandingPrincipal: usd("2.1") }))).toMatchObject({ binding: "exposure", terms: { principal: usd("0.4") } });
    // daily cap: 2 - 1.7 = 0.3
    expect(offer(feat(), pool({ dailyOriginatedToday: usd("1.7") }))).toMatchObject({ binding: "dailyCap", terms: { principal: usd("0.3") } });
  });

  it("the tier multiplier applies to the volume bound (B 0.75, C 0.5)", () => {
    expect(offer(feat({ count30: 25, activeDays30: 5 }), pool()).terms.principal).toBe(usd("0.75"));
    expect(offer(feat({ count30: 12, activeDays30: 2 }), pool()).terms.principal).toBe(usd("0.5"));
  });

  it("is rounded down to 0.01 and never above any on-chain cap", () => {
    const d = offer(feat({ organic30: "4567891" }), pool()); // 20% = 913,578.2 raw
    expect(d.terms.principal).toBe(910_000n);
    expect(d.terms.principal % PRINCIPAL_STEP).toBe(0n);
    const odd = pool({ idleCash: 777_777n });
    expect(offer(feat(), odd).terms.principal).toBe(770_000n);
  });

  it("over-committed pools (outstanding or originated above the cap) give 0, not a negative bound", () => {
    expect(principalCap(usd("5"), "A", pool({ outstandingPrincipal: usd("3") }))).toEqual({ amount: 0n, binding: "exposure" });
    expect(reasons(feat(), pool({ dailyOriginatedToday: usd("2.5") }))).toEqual(["pool_capacity"]);
  });

  it("fee and total owed match the pool's arithmetic: fee = floor(principal x feeBps / 10,000)", () => {
    const d = offer(feat({ organic30: "4567891" }), pool());
    expect(d.terms.fee).toBe((910_000n * 600n) / 10_000n);
    expect(d.terms.totalOwed).toBe(910_000n + 54_600n);
  });
});

describe("Bounds", () => {
  it("every offer is inside the on-chain fee, holdback and term bounds and every cap (property test, 5,000 cases)", () => {
    let seed = 42;
    const rnd = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
    const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
    let offers = 0;
    for (let i = 0; i < 5_000; i++) {
      const minFee = int(0, 1500), minHold = int(0, 3000), minTerm = int(1, 80);
      const p = pool(
        {
          idleCash: BigInt(int(0, 5_000_000)),
          outstandingPrincipal: BigInt(int(0, 3_000_000)),
          dailyOriginatedToday: BigInt(int(0, 2_500_000)),
          advanceStatus: [0, 2][int(0, 1)]!,
        },
        {
          maxPerMerchant: BigInt(int(0, 3_000_000)),
          maxExposure: BigInt(int(0, 5_000_000)),
          dailyCap: BigInt(int(0, 3_000_000)),
          minFeeBps: minFee, maxFeeBps: minFee + int(0, 1500),
          minHoldbackBps: minHold, maxHoldbackBps: minHold + int(0, 3000),
          minTermDays: minTerm, maxTermDays: minTerm + int(0, 100),
        },
      );
      const f = feat({
        count30: int(0, 80), activeDays30: int(0, 30), payers30: int(0, 20),
        topPayerShareBps: int(0, 10_000), washShareBps: int(0, 10_000),
        organic30: String(int(0, 20_000_000)), delinquentThenClosed: rnd() < 0.2,
      });
      const d = decide(f, p);
      if (d.decision !== "offer") continue;
      offers++;
      const t = d.terms, l = p.limits;
      expect(t.feeBps).toBeGreaterThanOrEqual(l.minFeeBps);
      expect(t.feeBps).toBeLessThanOrEqual(l.maxFeeBps);
      expect(t.holdbackBps).toBeGreaterThanOrEqual(l.minHoldbackBps);
      expect(t.holdbackBps).toBeLessThanOrEqual(l.maxHoldbackBps);
      expect(t.termDays).toBeGreaterThanOrEqual(l.minTermDays);
      expect(t.termDays).toBeLessThanOrEqual(l.maxTermDays);
      expect(t.principal).toBeGreaterThanOrEqual(50_000n);
      expect(t.principal % 10_000n).toBe(0n);
      expect(t.principal).toBeLessThanOrEqual(l.maxPerMerchant);
      expect(t.principal).toBeLessThanOrEqual(p.idleCash);
      expect(p.outstandingPrincipal + t.principal).toBeLessThanOrEqual(l.maxExposure);
      expect(p.dailyOriginatedToday + t.principal).toBeLessThanOrEqual(l.dailyCap);
    }
    expect(offers).toBeGreaterThan(100); // the property was actually exercised
  });
});
