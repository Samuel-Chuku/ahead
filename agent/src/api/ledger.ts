import type { Store } from "../store/Store";
import { DAY, DUST_RAW } from "../underwriter/features";

/**
 * Read-only views of the index for the web app: a merchant's sales, its current advance and its sales per
 * UTC day. Every query stops at `asOfBlock` (the last block the indexer has fully read), so a response never
 * mixes rows from past that block with a label that says it's from that block.
 * Amounts are raw 6-decimal units as exact decimal strings; addresses and hashes are lowercase hex.
 */

export const SALES_LIMIT_MAX = 100;
export const DAYS_MAX = 90;

/** A point on chain: the transaction and where it landed. */
export interface TxRef {
  txHash: string;
  blockNumber: number;
  blockTime: number;
  logIndex: number;
}

export interface SaleRow extends TxRef {
  orderId: string;
  payer: string;
  amount: string;
  holdback: string;
  /** The advance repayment this sale's holdback made (same transaction), split as the pool split it; null if none. */
  repayment: SaleRepayment | null;
}

/** What a sale's holdback repaid: which advance, how much, and the principal and fee parts of it. */
export interface SaleRepayment {
  advanceId: string;
  amount: string;
  principalPart: string;
  feePart: string;
}

/** A sale seen from the buyer's side: the shop it was paid to, and what (if anything) it repaid. */
export interface PurchaseRow extends SaleRow {
  merchant: string;
}

export interface Repayment extends TxRef {
  amount: string;
  /** What was still owed after this repayment, as the contract reported it. */
  remaining: string;
  /** The sale whose holdback made this repayment (same transaction). */
  orderId: string | null;
}

export type AdvanceStatus = "active" | "delinquent" | "repaid" | "written_off";

export interface Advance {
  advanceId: string;
  offerHash: string;
  principal: string;
  fee: string;
  /** principal + fee. */
  owed: string;
  repaid: string;
  /** owed - repaid. */
  remaining: string;
  holdbackBps: number;
  /** Unix seconds. */
  termEnd: number;
  status: AdvanceStatus;
  accepted: TxRef;
  closed: TxRef | null;
  delinquent: TxRef | null;
  writtenOff: TxRef | null;
  /** Oldest first. */
  repayments: Repayment[];
}

export interface DayCount {
  /** UTC date, YYYY-MM-DD. */
  date: string;
  /** Non-dust sales (at least 0.01 tUSD8) that day: the same rule as the features' active days. */
  sales: number;
  /** Their total, raw 6-decimal units as a decimal string. */
  volume: string;
}

export type PoolRowKind = "deposit" | "withdraw" | "advance" | "repaid";

/** One line of the pool's own ledger: money in from a lender, out to a lender or a merchant, or back through a sale. */
export interface PoolRow extends TxRef {
  kind: PoolRowKind;
  /** Raw 6-decimal units: assets deposited or withdrawn, principal paid out, or the amount repaid. */
  amount: string;
  /** The lender (deposit, withdraw) or the merchant (advance, repaid). */
  account: string;
  advanceId: string | null;
  /** For a repayment: the part that returned principal and the part that is the pool's fee income. */
  principalPart: string | null;
  feePart: string | null;
  /**
   * For a repayment made by a sale: that sale (the checkout's Paid in the same transaction). Its `holdback` went
   * to the pool and `amount − holdback` to the shop. Null for any other row, and for a prepayment.
   */
  sale: SaleRef | null;
}

export interface SaleRef {
  orderId: string;
  payer: string;
  /** Raw 6-decimal units the buyer paid. */
  amount: string;
  /** The part of it that went to the pool. */
  holdback: string;
}

/** One owner action on the pool, from its own event: whoever made it (root key, or the watchdog's session). */
export interface ControlRow extends TxRef {
  event: "AgentSet" | "AgentRevoked" | "Paused" | "Unpaused" | "LimitsSet" | "WrittenOff" | "OwnershipTransferred";
  args: Record<string, string>;
  /** "watchdog" when the watchdog's session key sent it (its action log has this transaction); else null. */
  by: "watchdog" | null;
}

export interface PoolActivity {
  totals: {
    deposited: string;
    withdrawn: string;
    advanced: string;
    /** Everything that came back through sales. */
    repaid: string;
    /** Of `repaid`, the principal returned and the fee the pool earned (split exactly as the pool splits it). */
    principalRepaid: string;
    feeIncome: string;
  };
  /** Newest first. */
  rows: PoolRow[];
}

interface EventRow {
  event: string;
  tx_hash: string;
  log_index: number;
  block_number: number;
  block_time: number;
  args_json: string;
  order_id: string | null;
  sale_payer?: string | null;
  sale_amount?: string | null;
  sale_holdback?: string | null;
}

const ref = (r: EventRow): TxRef => ({ txHash: r.tx_hash, blockNumber: r.block_number, blockTime: r.block_time, logIndex: r.log_index });

/** `before` cursor for paging sales: "<blockNumber>:<logIndex>", exclusive. */
export function parseCursor(s: string): { block: number; logIndex: number } | null {
  const m = /^(\d{1,15}):(\d{1,9})$/.exec(s);
  return m ? { block: Number(m[1]), logIndex: Number(m[2]) } : null;
}

export class Ledger {
  private readonly times = new Map<number, number>();
  /** The pool's full history for one as-of block: the web app polls, so it is computed once per block. */
  private poolCache: { asOf: number; value: Promise<{ totals: PoolActivity["totals"]; rows: PoolRow[] }> } | null = null;

  constructor(
    private readonly store: Store,
    /** Unix seconds of a block (the chain's, not the server's clock). */
    private readonly blockTime: (block: bigint) => Promise<number>,
  ) {}

  /** The merchant's sales up to `asOfBlock`, newest first, and the cursor for the next page (null at the end). */
  async sales(
    merchant: string,
    asOfBlock: number,
    o: { limit: number; before?: { block: number; logIndex: number } },
  ): Promise<{ sales: SaleRow[]; next: string | null }> {
    const before = o.before ?? { block: asOfBlock + 1, logIndex: 0 };
    const rows = await this.store.query<SaleRow>(
      `SELECT order_id AS orderId, payer, amount, holdback, block_number AS blockNumber, block_time AS blockTime,
              tx_hash AS txHash, log_index AS logIndex
         FROM sales
        WHERE merchant = ? AND block_number <= ?
          AND (block_number < ? OR (block_number = ? AND log_index < ?))
        ORDER BY block_number DESC, log_index DESC
        LIMIT ?`,
      [merchant.toLowerCase(), asOfBlock, before.block, before.block, before.logIndex, o.limit + 1],
    );
    return this.page(rows, o.limit, asOfBlock);
  }

  /**
   * Everything one wallet bought through the checkout up to `asOfBlock`, newest first, with the shop each sale went
   * to and the repayment it made (if the shop had an advance open). Paged like `sales`.
   */
  async purchases(
    payer: string,
    asOfBlock: number,
    o: { limit: number; before?: { block: number; logIndex: number } },
  ): Promise<{ purchases: PurchaseRow[]; next: string | null }> {
    const before = o.before ?? { block: asOfBlock + 1, logIndex: 0 };
    const rows = await this.store.query<PurchaseRow>(
      `SELECT merchant, order_id AS orderId, payer, amount, holdback, block_number AS blockNumber, block_time AS blockTime,
              tx_hash AS txHash, log_index AS logIndex
         FROM sales
        WHERE payer = ? AND block_number <= ?
          AND (block_number < ? OR (block_number = ? AND log_index < ?))
        ORDER BY block_number DESC, log_index DESC
        LIMIT ?`,
      [payer.toLowerCase(), asOfBlock, before.block, before.block, before.logIndex, o.limit + 1],
    );
    const { sales, next } = await this.page(rows, o.limit, asOfBlock);
    return { purchases: sales, next };
  }

  /** Trims a query's limit+1 rows to a page, attaches each sale's repayment, and makes the next cursor. */
  private async page<T extends Omit<SaleRow, "repayment">>(rows: T[], limit: number, asOfBlock: number) {
    const more = rows.length > limit;
    const page = more ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const bySale = new Map<string, SaleRepayment>();
    if (page.some((r) => BigInt(r.holdback) > 0n)) {
      for (const r of (await this.poolAll(asOfBlock)).rows) {
        if (r.kind === "repaid" && r.sale)
          bySale.set(`${r.txHash}:${r.sale.orderId}`, { advanceId: r.advanceId!, amount: r.amount, principalPart: r.principalPart!, feePart: r.feePart! });
      }
    }
    const sales = page.map((r) => ({ ...r, repayment: bySale.get(`${r.txHash}:${r.orderId}`) ?? null }));
    return { sales, next: more && last ? `${last.blockNumber}:${last.logIndex}` : null };
  }

  /** The merchant's most recent advance as of `asOfBlock`, with every repayment, or null if it never had one. */
  async advance(merchant: string, asOfBlock: number): Promise<Advance | null> {
    const m = merchant.toLowerCase();
    const [acc] = await this.store.query<EventRow>(
      `SELECT event, tx_hash, log_index, block_number, block_time, args_json, NULL AS order_id
         FROM ahead_events
        WHERE event = 'OfferAccepted' AND json_extract(args_json, '$.merchant') = ? AND block_number <= ?
        ORDER BY block_number DESC, log_index DESC
        LIMIT 1`,
      [m, asOfBlock],
    );
    if (!acc) return null;
    const a = JSON.parse(acc.args_json) as { advanceId: string; principal: string; fee: string; holdbackBps: number; termEnd: string; offerHash: string };

    // The pool calls Repaid before the checkout emits Paid, in the same transaction, so a repayment's sale is
    // the merchant's first Paid after it in that transaction.
    const events = await this.store.query<EventRow>(
      `SELECT e.event, e.tx_hash, e.log_index, e.block_number, e.block_time, e.args_json,
              (SELECT s.order_id FROM sales s
                WHERE s.tx_hash = e.tx_hash AND s.merchant = ? AND s.log_index > e.log_index
                ORDER BY s.log_index LIMIT 1) AS order_id
         FROM ahead_events e
        WHERE e.event IN ('Repaid', 'AdvanceClosed', 'Delinquent', 'WrittenOff')
          AND json_extract(e.args_json, '$.advanceId') = ? AND e.block_number <= ?
        ORDER BY e.block_number, e.log_index`,
      [m, String(a.advanceId), asOfBlock],
    );

    const repayments: Repayment[] = [];
    let closed: TxRef | null = null;
    let delinquent: TxRef | null = null;
    let writtenOff: TxRef | null = null;
    let repaid = 0n;
    for (const e of events) {
      if (e.event === "Repaid") {
        const r = JSON.parse(e.args_json) as { amount: string; remaining: string };
        repaid += BigInt(r.amount);
        repayments.push({ ...ref(e), amount: r.amount, remaining: r.remaining, orderId: e.order_id });
      } else if (e.event === "AdvanceClosed") closed = ref(e);
      else if (e.event === "Delinquent") delinquent ??= ref(e);
      else if (e.event === "WrittenOff") writtenOff = ref(e);
    }
    const owed = BigInt(a.principal) + BigInt(a.fee);
    // On chain a written-off advance keeps that status even if it's later repaid in full.
    const status: AdvanceStatus = writtenOff ? "written_off" : closed ? "repaid" : delinquent ? "delinquent" : "active";
    return {
      advanceId: String(a.advanceId),
      offerHash: a.offerHash,
      principal: a.principal,
      fee: a.fee,
      owed: owed.toString(),
      repaid: repaid.toString(),
      remaining: (owed - repaid).toString(),
      holdbackBps: Number(a.holdbackBps),
      termEnd: Number(a.termEnd),
      status,
      accepted: ref(acc),
      closed,
      delinquent,
      writtenOff,
      repayments,
    };
  }

  /**
   * Non-dust sales per UTC day for the `days` days ending on the day of `asOfBlock`, oldest first, with a
   * row for every day (zero included).
   */
  async days(merchant: string, asOfBlock: number, days: number): Promise<{ asOfTime: number; days: DayCount[] }> {
    const asOfTime = await this.timeOf(asOfBlock);
    const lastDay = Math.floor(asOfTime / DAY);
    const firstDay = lastDay - days + 1;
    const rows = await this.store.query<{ day: number; n: number; volume: number | bigint }>(
      `SELECT block_time / ${DAY} AS day, count(*) AS n, sum(CAST(amount AS INTEGER)) AS volume
         FROM sales
        WHERE merchant = ? AND block_number <= ? AND block_time >= ? AND CAST(amount AS INTEGER) >= ?
        GROUP BY day`,
      [merchant.toLowerCase(), asOfBlock, firstDay * DAY, Number(DUST_RAW)],
    );
    const byDay = new Map(rows.map((r) => [Number(r.day), { sales: Number(r.n), volume: BigInt(r.volume).toString() }]));
    const out: DayCount[] = [];
    for (let d = firstDay; d <= lastDay; d++) {
      out.push({ date: new Date(d * DAY * 1000).toISOString().slice(0, 10), ...(byDay.get(d) ?? { sales: 0, volume: "0" }) });
    }
    return { asOfTime, days: out };
  }

  /**
   * The pool's ledger up to `asOfBlock`: totals over its whole history and the newest `limit` rows. A repayment
   * is split into principal and fee the way AheadPool._repay does it: pro rata (rounded down) until the
   * payment that closes the advance, which returns whatever principal is left.
   */
  async pool(asOfBlock: number, limit: number): Promise<PoolActivity> {
    const { totals, rows } = await this.poolAll(asOfBlock);
    return { totals, rows: rows.slice(-limit).reverse() };
  }

  /** The pool's whole ledger as of a block, oldest first (cached for that block). */
  private poolAll(asOfBlock: number): Promise<{ totals: PoolActivity["totals"]; rows: PoolRow[] }> {
    if (this.poolCache?.asOf !== asOfBlock) {
      const value = this.computePool(asOfBlock);
      value.catch(() => (this.poolCache = null));
      this.poolCache = { asOf: asOfBlock, value };
    }
    return this.poolCache.value;
  }

  private async computePool(asOfBlock: number): Promise<{ totals: PoolActivity["totals"]; rows: PoolRow[] }> {
    const events = await this.store.query<EventRow>(
      // A repayment's sale is the first Paid after it in the same transaction (the pool emits Repaid before the
      // checkout emits Paid). A prepayment has none.
      `SELECT e.event, e.tx_hash, e.log_index, e.block_number, e.block_time, e.args_json,
              s.order_id, s.payer AS sale_payer, s.amount AS sale_amount, s.holdback AS sale_holdback
         FROM ahead_events e
         LEFT JOIN sales s ON e.event = 'Repaid' AND s.tx_hash = e.tx_hash
              AND s.log_index = (SELECT MIN(x.log_index) FROM sales x WHERE x.tx_hash = e.tx_hash AND x.log_index > e.log_index)
        WHERE e.contract = 'pool' AND e.event IN ('Deposit', 'Withdraw', 'OfferAccepted', 'Repaid') AND e.block_number <= ?
        ORDER BY e.block_number, e.log_index`,
      [asOfBlock],
    );
    const advances = new Map<string, { merchant: string; principal: bigint; owed: bigint; principalRepaid: bigint }>();
    const t = { deposited: 0n, withdrawn: 0n, advanced: 0n, repaid: 0n, principalRepaid: 0n, feeIncome: 0n };
    const rows: PoolRow[] = [];
    for (const e of events) {
      const a = JSON.parse(e.args_json) as Record<string, string>;
      const base = { ...ref(e), advanceId: null, principalPart: null, feePart: null, sale: null };
      if (e.event === "Deposit") {
        t.deposited += BigInt(a.assets!);
        rows.push({ ...base, kind: "deposit", amount: a.assets!, account: a.lender! });
      } else if (e.event === "Withdraw") {
        t.withdrawn += BigInt(a.assets!);
        rows.push({ ...base, kind: "withdraw", amount: a.assets!, account: a.lender! });
      } else if (e.event === "OfferAccepted") {
        const principal = BigInt(a.principal!);
        advances.set(String(a.advanceId), { merchant: a.merchant!, principal, owed: principal + BigInt(a.fee!), principalRepaid: 0n });
        t.advanced += principal;
        rows.push({ ...base, kind: "advance", amount: a.principal!, account: a.merchant!, advanceId: String(a.advanceId) });
      } else {
        const adv = advances.get(String(a.advanceId));
        if (!adv) continue; // can't happen on chain: Repaid always follows its OfferAccepted
        const amount = BigInt(a.amount!);
        const principalPart = BigInt(a.remaining!) === 0n ? adv.principal - adv.principalRepaid : (amount * adv.principal) / adv.owed;
        adv.principalRepaid += principalPart;
        t.repaid += amount;
        t.principalRepaid += principalPart;
        t.feeIncome += amount - principalPart;
        rows.push({
          ...base,
          kind: "repaid",
          amount: a.amount!,
          account: adv.merchant,
          advanceId: String(a.advanceId),
          principalPart: principalPart.toString(),
          feePart: (amount - principalPart).toString(),
          sale: e.order_id ? { orderId: e.order_id, payer: e.sale_payer!, amount: e.sale_amount!, holdback: e.sale_holdback! } : null,
        });
      }
    }
    const totals = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.toString()])) as PoolActivity["totals"];
    return { totals, rows };
  }

  /** The owner's actions on the pool up to `asOfBlock`, newest first. */
  async controls(asOfBlock: number, limit: number): Promise<{ controls: ControlRow[] }> {
    const rows = await this.store.query<EventRow & { by_watchdog: number }>(
      `SELECT e.event, e.tx_hash, e.log_index, e.block_number, e.block_time, e.args_json, NULL AS order_id,
              EXISTS (SELECT 1 FROM watchdog_actions w WHERE lower(w.tx_hash) = lower(e.tx_hash) AND w.status = 'sent') AS by_watchdog
         FROM ahead_events e
        WHERE e.contract = 'pool' AND e.block_number <= ?
          AND e.event IN ('AgentSet', 'AgentRevoked', 'Paused', 'Unpaused', 'LimitsSet', 'WrittenOff', 'OwnershipTransferred')
        ORDER BY e.block_number DESC, e.log_index DESC
        LIMIT ?`,
      [asOfBlock, limit],
    );
    return {
      controls: rows.map((r) => ({
        ...ref(r),
        event: r.event as ControlRow["event"],
        args: JSON.parse(r.args_json) as Record<string, string>,
        by: r.by_watchdog ? "watchdog" : null,
      })),
    };
  }

  /** Block time with a one-entry cache: polling asks for the same block until the indexer moves. */
  private async timeOf(block: number): Promise<number> {
    const hit = this.times.get(block);
    if (hit !== undefined) return hit;
    const t = await this.blockTime(BigInt(block));
    this.times.clear();
    this.times.set(block, t);
    return t;
  }
}
