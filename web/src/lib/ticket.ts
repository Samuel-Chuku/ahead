import { dayMonth } from "./format.ts";

/**
 * What the Advance Ticket shows, and the arithmetic behind it. Pure functions, no React, so each rule is
 * tested on its own (ticket.test.ts).
 */

export const DAY = 86_400;

/** The ticket's state. "behind" is the contract's Delinquent flag, never our own pace estimate. */
export type TicketState = "offer" | "accepting" | "active" | "repaid" | "behind" | "written_off";

export interface TicketRepayment {
  /** Raw tUSD8 units. */
  amount: bigint;
  txHash: string;
  /** The sale whose holdback made this repayment; null when the shop paid early from its wallet. */
  orderId: string | null;
  blockTime: number;
}

export interface TicketModel {
  state: TicketState;
  merchant: string;
  tier: string | null;
  principal: bigint;
  /** principal + fee. */
  owed: bigint;
  feeBps: number;
  holdbackBps: number;
  termDays: number;
  /** The offer struct hash; the barcode is drawn from it. */
  offerHash: string;
  /** Offers only: unix seconds. */
  expiresAt?: number;
  /** From here on, an accepted advance. */
  advanceId?: string;
  acceptTxHash?: string;
  acceptedAt?: number;
  openedBlock?: number;
  /** Unix seconds. */
  dueAt?: number;
  repaid: bigint;
  /** Oldest first. */
  repayments: TicketRepayment[];
  closed?: { blockNumber: number; blockTime: number; txHash: string };
}

/** Cell n (0-based) of `cells` is repaid when repaid >= owed × (n + 1) / cells. No partial fill. */
export function filledCells(repaid: bigint, owed: bigint, cells: number): number {
  if (owed <= 0n) return 0;
  const n = (repaid * BigInt(cells)) / owed;
  return Number(n > BigInt(cells) ? BigInt(cells) : n);
}

/**
 * For each filled cell, the repayments whose money falls in that cell's band (owed × n / cells, owed × (n + 1)
 * / cells]. A small sale can sit inside one cell; a large one can span several.
 */
export function cellRepayments(repayments: TicketRepayment[], owed: bigint, cells: number): TicketRepayment[][] {
  const out: TicketRepayment[][] = Array.from({ length: cells }, () => []);
  if (owed <= 0n) return out;
  const c = BigInt(cells);
  let before = 0n;
  for (const r of repayments) {
    const after = before + r.amount;
    // Cells whose band overlaps (before, after]: band n is (owed*n/c, owed*(n+1)/c]. Compare scaled by c.
    for (let n = 0; n < cells; n++) {
      const lo = owed * BigInt(n);
      const hi = owed * BigInt(n + 1);
      if (before * c < hi && after * c > lo) out[n]!.push(r);
    }
    before = after;
  }
  return out;
}

/** Day of the term, 1-based and capped at the term: "DAY 12 OF 60". */
export function dayOfTerm(acceptedAt: number, termDays: number, now: number): number {
  return Math.min(termDays, Math.max(1, Math.floor((now - acceptedAt) / DAY) + 1));
}

/**
 * The pace label under the percentage. Expected = owed × elapsed / term. On pace when repaid >= 0.8 × expected.
 * Copy only: the Blocked state starts at the contract's own Delinquent flag.
 */
export function paceLabel(m: TicketModel, now: number): string {
  if (m.state === "repaid" && m.closed && m.acceptedAt !== undefined) {
    const days = Math.max(1, Math.ceil((m.closed.blockTime - m.acceptedAt) / DAY));
    return `Repaid in ${days} ${days === 1 ? "day" : "days"}`;
  }
  if (m.acceptedAt === undefined) return `${m.termDays} day term`;
  const day = dayOfTerm(m.acceptedAt, m.termDays, now);
  const elapsed = BigInt(Math.max(0, now - m.acceptedAt));
  const term = BigInt(m.termDays * DAY);
  // repaid >= 0.8 × owed × elapsed / term, in integers: repaid × term × 10 >= 8 × owed × elapsed.
  const onPace = m.repaid * term * 10n >= 8n * m.owed * elapsed;
  return `${onPace ? "On pace" : "Behind pace"} · day ${day} of ${m.termDays}`;
}

/**
 * The projection at the right of the footnote: remaining ÷ average daily repaid over the last 7 days, as a date.
 * Never before 3 days of history. Early repayments count in what's left but not in the pace: they were a choice,
 * not sales.
 */
export function projection(m: TicketModel, now: number): string {
  if (m.acceptedAt === undefined) return "";
  const elapsed = now - m.acceptedAt;
  if (elapsed < 3 * DAY) return "Projection after 3 days of sales";
  const windowStart = now - 7 * DAY;
  const recent = m.repayments.filter((r) => r.orderId !== null && r.blockTime > windowStart).reduce((s, r) => s + r.amount, 0n);
  if (recent === 0n) return "No sales repaid in the last 7 days";
  const window = BigInt(Math.min(7 * DAY, elapsed));
  const remaining = m.owed > m.repaid ? m.owed - m.repaid : 0n;
  // Seconds until repaid at this pace, rounded up: the date never comes earlier than the arithmetic says.
  const seconds = (remaining * window + recent - 1n) / recent;
  return `At this pace: repaid by ${dayMonth(now + Number(seconds))}`;
}

/** The right of the footnote once closed: early, on the due date, or late, by whole days. */
export function closedLabel(m: TicketModel): string {
  if (!m.closed || m.dueAt === undefined) return "";
  const diff = Math.round((m.dueAt - m.closed.blockTime) / DAY);
  if (diff === 0) return "Repaid on the due date";
  const n = Math.abs(diff);
  return `Repaid ${n} ${n === 1 ? "day" : "days"} ${diff > 0 ? "early" : "late"}`;
}

/** The barcode's bars: one slot per bit of the 32-byte hash, most significant bit first. */
export function hashBits(hash: string): boolean[] {
  const hex = hash.toLowerCase().replace(/^0x/, "").padStart(64, "0").slice(-64);
  const bits: boolean[] = [];
  for (const ch of hex) {
    const v = parseInt(ch, 16);
    for (let b = 3; b >= 0; b--) bits.push(((v >> b) & 1) === 1);
  }
  return bits;
}
