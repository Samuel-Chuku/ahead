/**
 * The repayment simulator: if a shop took an advance on these terms and sold this much a day, when would it be
 * repaid, and would it stay on pace? Integer maths on raw tUSD8 (6 decimals), the same as the contracts. Nothing
 * here touches the chain.
 */
import type { TierName, TierRow } from "./agent";

/**
 * The agent's tier table (agent/src/underwriter/policy.ts TIERS), for when the agent isn't reachable. The live
 * table from /merchants/:m/features is used whenever there is one.
 */
export const DEFAULT_TIERS: TierRow[] = [
  { tier: "A", minSales: 40, minDays: 7, feeBps: 600, holdbackBps: 1000, termDays: 60 },
  { tier: "B", minSales: 20, minDays: 4, feeBps: 900, holdbackBps: 1500, termDays: 45 },
  { tier: "C", minSales: 10, minDays: 2, feeBps: 1200, holdbackBps: 2000, termDays: 30 },
];

/** The agent sizes an advance at 20% of 30-day organic volume, times the tier's multiplier (policy.ts). */
const ADVANCE_RATE_BPS = 2000n;
const MULTIPLIER_BPS: Record<TierName, bigint> = { A: 10_000n, B: 7_500n, C: 5_000n };

/** The slider ranges, in raw tUSD8. The advance tops out at the pool's per-shop limit. */
export const PRINCIPAL_RANGE = { min: 50_000n, max: 1_500_000n, step: 10_000n } as const;
export const DAILY_RANGE = { min: 50_000n, max: 2_000_000n, step: 50_000n } as const;

export interface Simulation {
  owed: bigint;
  fee: bigint;
  /** Holdback per day at these daily sales. */
  perDay: bigint;
  /** Whole days until the holdback covers what is owed. */
  days: number;
  /** Repaid by the end of the term. */
  withinTerm: boolean;
  /**
   * Repaying at under half the expected pace (owed / term per day), which is when anyone may flag the advance
   * Delinquent after the 7-day grace (AheadPool.markDelinquent).
   */
  behind: boolean;
  /** Days to repay if daily sales halve: the holdback halves with them, there's no fixed instalment to miss. */
  daysAtHalf: number;
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

export function simulate(principal: bigint, row: Pick<TierRow, "feeBps" | "holdbackBps" | "termDays">, dailySales: bigint): Simulation {
  const fee = (principal * BigInt(row.feeBps)) / 10_000n;
  const owed = principal + fee;
  const perDay = (dailySales * BigInt(row.holdbackBps)) / 10_000n;
  const halfPerDay = perDay / 2n;
  const days = perDay > 0n ? Number(ceilDiv(owed, perDay)) : Infinity;
  const daysAtHalf = halfPerDay > 0n ? Number(ceilDiv(owed, halfPerDay)) : Infinity;
  const term = BigInt(row.termDays);
  return {
    owed,
    fee,
    perDay,
    days,
    withinTerm: days <= row.termDays,
    // Behind when repaid < owed × elapsed / term × 50%, i.e. perDay × 2 × term < owed (no rounding).
    behind: perDay * 2n * term < owed,
    daysAtHalf,
  };
}

/** Snap a raw amount to a slider's range and step. */
export function snap(v: bigint, r: { min: bigint; max: bigint; step: bigint }): bigint {
  const c = v < r.min ? r.min : v > r.max ? r.max : v;
  return ((c + r.step / 2n) / r.step) * r.step;
}

/** Average sales per active day over the last 30 days, or null without any. */
export function dailyAverage(organic30: bigint, activeDays30: number): bigint | null {
  return activeDays30 > 0 ? organic30 / BigInt(activeDays30) : null;
}

/** Roughly what the agent would offer at this tier, before the pool's caps: 20% of volume × the multiplier. */
export function estimatedAdvance(organic30: bigint, tier: TierName): bigint {
  return (organic30 * ADVANCE_RATE_BPS * MULTIPLIER_BPS[tier]) / 100_000_000n;
}
