import type { Store } from "../store/Store";
import { fundingEdges, salesFor } from "../indexer/queries";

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

/**
 * Feature set for one merchant, windows ending at `asOfTime`. A sale is in the 30-day window when
 * asOfTime - 30 days < block_time <= asOfTime (likewise for 7 days). Three SQL statements in total.
 */
export async function computeFeatures(
  store: Store,
  merchant: string,
  asOf: { time: number; block: number },
): Promise<Features> {
  const m = merchant.toLowerCase();
  const from30 = asOf.time - WINDOW_LONG_DAYS * DAY + 1;
  const from7 = asOf.time - WINDOW_SHORT_DAYS * DAY + 1;
  const sales = await salesFor(store, m, from30, asOf.time);
  const edges = await fundingEdges(store, m, from30);
  const [own] = await store.query<{ addrs: string | null; written_off: number; delinquent_closed: number }>(
    `SELECT (SELECT json_group_array(address) FROM merchant_addresses WHERE merchant = ?) AS addrs,
            EXISTS (SELECT 1 FROM ahead_events WHERE event = 'WrittenOff' AND json_extract(args_json, '$.merchant') = ?) AS written_off,
            EXISTS (SELECT 1 FROM ahead_events d JOIN ahead_events c
                      ON json_extract(c.args_json, '$.advanceId') = json_extract(d.args_json, '$.advanceId')
                     WHERE d.event = 'Delinquent' AND c.event = 'AdvanceClosed'
                       AND json_extract(d.args_json, '$.merchant') = ?
                       AND json_extract(c.args_json, '$.merchant') = ?
                       AND (c.block_number > d.block_number OR (c.block_number = d.block_number AND c.log_index > d.log_index))
                   ) AS delinquent_closed`,
    [m, m, m, m],
  );
  const ownAddrs = new Set<string>(JSON.parse(own?.addrs ?? "[]"));
  const funded = new Set(edges.map((e) => e.to));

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
    writtenOff: own?.written_off === 1,
    delinquentThenClosed: own?.delinquent_closed === 1,
  };
}
