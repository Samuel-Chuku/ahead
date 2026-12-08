/**
 * The feature maths, with no database: the agent feeds it rows from its index (features.ts), the simulator feeds it
 * sales from its in-browser chain. Pure and deterministic.
 */
/** Merchant features the underwriter scores (design doc Section 18, item 8). */
export const DAY = 86_400;
export const WINDOW_LONG_DAYS = 30;
export const WINDOW_SHORT_DAYS = 7;
/** Sales under 0.01 tUSD8 count toward volume but not toward count, active days or distinct payers. */
export const DUST_RAW = 10_000n;
/** Shares are basis points (0–10,000). */
export const BPS = 10_000n;

export interface Features {
  merchant: string;
  /** Windows end here: the safe head's block time (unix seconds). */
  asOfTime: number;
  asOfBlock: number;
  /** Raw 6-decimal units as decimal strings. */
  volume30: string;
  volume7: string;
  /** Non-dust sales. */
  count30: number;
  count7: number;
  /** Distinct payers of non-dust sales, 30 days. */
  payers30: number;
  /** Largest single payer's share of 30-day volume, in bps. */
  topPayerShareBps: number;
  /** UTC days with at least one non-dust sale, 30 days. */
  activeDays30: number;
  /** 30-day volume paid by funded payers or by the merchant's own addresses. */
  washVolume30: string;
  washShareBps: number;
  /** volume30 - washVolume30. */
  organic30: string;
  /** History: any WrittenOff advance. */
  writtenOff: boolean;
  /** History: a past Delinquent advance that later reached AdvanceClosed. */
  delinquentThenClosed: boolean;
}

const share = (part: bigint, total: bigint) => (total === 0n ? 0 : Number((part * BPS) / total));

/** A sale as the fold needs it. */
export interface FoldSale {
  payer: string;
  /** Raw 6-decimal units. */
  amount: string | bigint;
  blockTime: number;
}

export interface FoldInput {
  merchant: string;
  asOf: { time: number; block: number };
  /** Sales with asOfTime - 30 days < blockTime <= asOfTime. */
  sales: FoldSale[];
  /** Payers the merchant's own addresses funded in the window. */
  funded: Set<string>;
  /** The merchant's own addresses (itself and its payouts). */
  own: Set<string>;
  writtenOff: boolean;
  delinquentThenClosed: boolean;
}

/** Features from a merchant's 30-day sales and funding edges. */
export function foldFeatures(input: FoldInput): Features {
  const { asOf, sales, funded } = input;
  const ownAddrs = input.own;
  const m = input.merchant.toLowerCase();
  const from7 = asOf.time - WINDOW_SHORT_DAYS * DAY + 1;

  let volume30 = 0n;
  let volume7 = 0n;
  let wash = 0n;
  let count30 = 0;
  let count7 = 0;
  const payers = new Set<string>();
  const days = new Set<number>();
  const byPayer = new Map<string, bigint>();
  for (const s of sales) {
    const amount = BigInt(s.amount);
    const dust = amount < DUST_RAW;
    volume30 += amount;
    byPayer.set(s.payer, (byPayer.get(s.payer) ?? 0n) + amount);
    if (funded.has(s.payer) || ownAddrs.has(s.payer)) wash += amount;
    const recent = s.blockTime >= from7;
    if (recent) volume7 += amount;
    if (!dust) {
      count30++;
      if (recent) count7++;
      payers.add(s.payer);
      days.add(Math.floor(s.blockTime / DAY));
    }
  }
  let top = 0n;
  for (const v of byPayer.values()) if (v > top) top = v;

  return {
    merchant: m,
    asOfTime: asOf.time,
    asOfBlock: asOf.block,
    volume30: volume30.toString(),
    volume7: volume7.toString(),
    count30,
    count7,
    payers30: payers.size,
    topPayerShareBps: share(top, volume30),
    activeDays30: days.size,
    washVolume30: wash.toString(),
    washShareBps: share(wash, volume30),
    organic30: (volume30 - wash).toString(),
    writtenOff: input.writtenOff,
    delinquentThenClosed: input.delinquentThenClosed,
  };
}
