import type { Features } from "./features";

/** On-chain pool state read at decision time (P3). Amounts are raw 6-decimal units. */
export interface PoolState {
  limits: {
    maxPerMerchant: bigint;
    maxExposure: bigint;
    dailyCap: bigint;
    minFeeBps: number;
    maxFeeBps: number;
    minHoldbackBps: number;
    maxHoldbackBps: number;
    minTermDays: number;
    maxTermDays: number;
  };
  idleCash: bigint;
  outstandingPrincipal: bigint;
  /** dailyOriginated(block.timestamp / 1 days) for today. */
  dailyOriginatedToday: bigint;
  /** The merchant's current advance status: 0 None, 1 Active, 2 Repaid, 3 Delinquent, 4 WrittenOff. */
  advanceStatus: number;
}

/**
 * Decline reasons, in priority order: when several apply, all are returned in this order and the first is the
 * main reason (the one the decision shows and the rationale must name).
 */
export const DECLINE_REASONS = [
  "written_off",
  "advance_exists",
  "wash_share",
  "too_few_sales",
  "too_few_payers",
  "payer_concentration",
  "prior_delinquency",
  "insufficient_history",
  "volume_too_low",
  "pool_capacity",
] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];

export type Tier = "A" | "B" | "C";

/** P3 tier table. Both thresholds must be met. */
export const TIERS: { tier: Tier; minSales: number; minDays: number; multiplierBps: number; feeBps: number; holdbackBps: number; termDays: number }[] = [
  { tier: "A", minSales: 40, minDays: 7, multiplierBps: 10_000, feeBps: 600, holdbackBps: 1_000, termDays: 60 },
  { tier: "B", minSales: 20, minDays: 4, multiplierBps: 7_500, feeBps: 900, holdbackBps: 1_500, termDays: 45 },
  { tier: "C", minSales: 10, minDays: 2, multiplierBps: 5_000, feeBps: 1_200, holdbackBps: 2_000, termDays: 30 },
];

/** P3 decline floors. */
export const FLOORS = { minSales: 10, minPayers: 5, maxTopPayerBps: 5_000, maxWashBps: 3_000 } as const;
/** 20% of organic volume, before the tier multiplier. */
export const ADVANCE_RATE_BPS = 2_000n;
/** Principal is rounded down to 0.01 tUSD8 and must be at least 0.05 tUSD8. */
export const PRINCIPAL_STEP = 10_000n;
export const PRINCIPAL_MIN = 50_000n;

export type PrincipalBound = "volume" | "maxPerMerchant" | "idleCash" | "exposure" | "dailyCap";

export interface Terms {
  principal: bigint;
  feeBps: number;
  holdbackBps: number;
  termDays: number;
  /** floor(principal * feeBps / 10,000), as the pool computes it. */
  fee: bigint;
  totalOwed: bigint;
}

export type Decision =
  | { decision: "offer"; tier: Tier; terms: Terms; binding: PrincipalBound; reasons: [] }
  | { decision: "decline"; reasons: DeclineReason[]; tier?: Tier; binding?: PrincipalBound };

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const sortReasons = (r: DeclineReason[]) => [...new Set(r)].sort((a, b) => DECLINE_REASONS.indexOf(a) - DECLINE_REASONS.indexOf(b));

/** The tier a merchant reaches on count and active days alone, before history (P3). */
export function baseTier(f: Pick<Features, "count30" | "activeDays30">): Tier | undefined {
  return TIERS.find((t) => f.count30 >= t.minSales && f.activeDays30 >= t.minDays)?.tier;
}

/** P4: a past delinquency that closed drops one tier; from C there is no tier left. */
export function tierAfterHistory(tier: Tier | undefined, f: Pick<Features, "delinquentThenClosed">): Tier | undefined {
  if (!tier || !f.delinquentThenClosed) return tier;
  return tier === "A" ? "B" : tier === "B" ? "C" : undefined;
}

/** Principal and which of the five bounds was binding (P3). Not rounded. */
export function principalCap(organic: bigint, tier: Tier, pool: PoolState): { amount: bigint; binding: PrincipalBound } {
  const t = TIERS.find((x) => x.tier === tier)!;
  const nonNeg = (v: bigint) => (v > 0n ? v : 0n);
  const bounds: [PrincipalBound, bigint][] = [
    ["volume", (organic * ADVANCE_RATE_BPS * BigInt(t.multiplierBps)) / 100_000_000n],
    ["maxPerMerchant", pool.limits.maxPerMerchant],
    ["idleCash", nonNeg(pool.idleCash)],
    ["exposure", nonNeg(pool.limits.maxExposure - pool.outstandingPrincipal)],
    ["dailyCap", nonNeg(pool.limits.dailyCap - pool.dailyOriginatedToday)],
  ];
  // The first bound with the smallest value wins, so a tie with the volume term reports "volume".
  let best = bounds[0]!;
  for (const b of bounds) if (b[1] < best[1]) best = b;
  return { amount: best[1], binding: best[0] };
}

/** Terms for a tier, clamped to the pool's on-chain bounds (design doc Section 3). */
export function termsFor(tier: Tier, principal: bigint, pool: PoolState): Terms {
  const t = TIERS.find((x) => x.tier === tier)!;
  const l = pool.limits;
  const feeBps = clamp(t.feeBps, l.minFeeBps, l.maxFeeBps);
  const holdbackBps = clamp(t.holdbackBps, l.minHoldbackBps, l.maxHoldbackBps);
  const termDays = clamp(t.termDays, l.minTermDays, l.maxTermDays);
  const fee = (principal * BigInt(feeBps)) / 10_000n;
  return { principal, feeBps, holdbackBps, termDays, fee, totalOwed: principal + fee };
}

/** The underwriting decision (P3, P4). Pure: features from the index, pool state from the chain. */
export function decide(f: Features, pool: PoolState): Decision {
  const reasons: DeclineReason[] = [];
  if (f.writtenOff || pool.advanceStatus === 4) reasons.push("written_off");
  if (pool.advanceStatus === 1 || pool.advanceStatus === 3) reasons.push("advance_exists");
  if (f.washShareBps > FLOORS.maxWashBps) reasons.push("wash_share");
  if (f.count30 < FLOORS.minSales) reasons.push("too_few_sales");
  if (f.payers30 < FLOORS.minPayers) reasons.push("too_few_payers");
  if (f.topPayerShareBps > FLOORS.maxTopPayerBps) reasons.push("payer_concentration");
  if (reasons.length > 0) return { decision: "decline", reasons: sortReasons(reasons) };

  const base = baseTier(f);
  if (!base) return { decision: "decline", reasons: ["insufficient_history"] };
  const tier = tierAfterHistory(base, f);
  if (!tier) return { decision: "decline", reasons: ["prior_delinquency"] };

  const cap = principalCap(BigInt(f.organic30), tier, pool);
  const principal = (cap.amount / PRINCIPAL_STEP) * PRINCIPAL_STEP;
  if (principal < PRINCIPAL_MIN) {
    return { decision: "decline", reasons: [cap.binding === "volume" ? "volume_too_low" : "pool_capacity"], tier, binding: cap.binding };
  }
  return { decision: "offer", tier, terms: termsFor(tier, principal, pool), binding: cap.binding, reasons: [] };
}
