import type { Store } from "../store/Store";

export interface Sale {
  merchant: string;
  orderId: string;
  payer: string;
  /** Raw 6-decimal units, as an exact decimal string. */
  amount: string;
  holdback: string;
  blockNumber: number;
  blockTime: number;
  txHash: string;
  logIndex: number;
}

export interface FundingEdge {
  /** The merchant address (the merchant itself or a current or past payout) the money came from. */
  from: string;
  /** A payer in the merchant's sales. */
  to: string;
  amount: string;
  blockNumber: number;
  blockTime: number;
  txHash: string;
  logIndex: number;
}

/** The merchant's sales with `fromTime <= block_time <= toTime` (unix seconds), oldest first. One statement. */
export function salesFor(store: Store, merchant: string, fromTime: number, toTime: number): Promise<Sale[]> {
  return store.query<Sale>(
    `SELECT merchant, order_id AS orderId, payer, amount, holdback, block_number AS blockNumber,
            block_time AS blockTime, tx_hash AS txHash, log_index AS logIndex
       FROM sales
      WHERE merchant = ? AND block_time >= ? AND block_time <= ?
      ORDER BY block_number, log_index`,
    [merchant.toLowerCase(), fromTime, toTime],
  );
}

/**
 * tUSD8 transfers from any of the merchant's addresses (itself, current and past payouts) to any payer in
 * its sales at or after `fromTime`. One statement, however many sales or transfers there are.
 */
export function fundingEdges(store: Store, merchant: string, fromTime: number): Promise<FundingEdge[]> {
  const m = merchant.toLowerCase();
  return store.query<FundingEdge>(
    `SELECT t.from_addr AS "from", t.to_addr AS "to", t.amount, t.block_number AS blockNumber,
            t.block_time AS blockTime, t.tx_hash AS txHash, t.log_index AS logIndex
       FROM transfers t
      WHERE t.from_addr IN (SELECT address FROM merchant_addresses WHERE merchant = ?)
        AND t.to_addr IN (SELECT payer FROM sales WHERE merchant = ? AND block_time >= ?)
      ORDER BY t.block_number, t.log_index`,
    [m, m, fromTime],
  );
}

/** Last indexed block per stream. */
export async function cursors(store: Store): Promise<Record<string, bigint>> {
  const rows = await store.query<{ stream: string; block_number: number }>(`SELECT stream, block_number FROM cursors`);
  return Object.fromEntries(rows.map((r) => [r.stream, BigInt(r.block_number)]));
}

/** Cached timestamps for `numbers`. One statement. */
export async function knownBlockTimes(store: Store, numbers: bigint[]): Promise<Map<bigint, number>> {
  if (numbers.length === 0) return new Map();
  const rows = await store.query<{ number: number; time: number }>(
    `SELECT number, time FROM blocks WHERE number IN (SELECT value FROM json_each(?))`,
    [JSON.stringify(numbers.map(Number))],
  );
  return new Map(rows.map((r) => [BigInt(r.number), r.time]));
}

/** Blocks the slowest stream is behind the safe head (0 if ahead of it). */
export function lag(safeHead: bigint, streamCursors: bigint[]): bigint {
  if (streamCursors.length === 0) return safeHead;
  const min = streamCursors.reduce((a, b) => (b < a ? b : a));
  return safeHead > min ? safeHead - min : 0n;
}

/** Row counts per table, for logs and tests. */
export async function counts(store: Store): Promise<Record<string, number>> {
  const [r] = await store.query<Record<string, number>>(
    `SELECT (SELECT count(*) FROM ahead_events) AS ahead_events, (SELECT count(*) FROM sales) AS sales,
            (SELECT count(*) FROM merchant_addresses) AS merchant_addresses,
            (SELECT count(*) FROM transfers) AS transfers, (SELECT count(*) FROM blocks) AS blocks`,
  );
  return { ...r! };
}
