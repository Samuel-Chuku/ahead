import { bpsPercent } from "./format.ts";
import { DAY, type TicketModel, type TicketState } from "./ticket.ts";
import type { Advance, Decision, Features, OfferResult, TierName, TierRow } from "./agent.ts";

/**
 * Merchant names never come from chain: a contract only knows an address. The two demo merchants are named
 * here; any other address shows its short address. Their addresses come from NEXT_PUBLIC_MERCHANT_GOOD and
 * NEXT_PUBLIC_MERCHANT_WASH so the demo wallets stay out of the code.
 */
const NAMES: [string | undefined, string][] = [
  [process.env.NEXT_PUBLIC_MERCHANT_GOOD, "Mama's Provisions"],
  [process.env.NEXT_PUBLIC_MERCHANT_WASH, "Bright Star Gadgets"],
];

export function merchantName(address: string): string | null {
  const a = address.toLowerCase();
  for (const [addr, name] of NAMES) if (addr && addr.trim().toLowerCase() === a) return name;
  return null;
}

/** What each demo shop sells, for its tag in the /merchants directory. */
const CATEGORIES: Record<string, string> = { "Mama's Provisions": "Groceries", "Bright Star Gadgets": "Electronics" };

/** Every named shop, for the /merchants directory: address, display name and category, in the order above. */
export const KNOWN_MERCHANTS: { address: string; name: string; category: string | null }[] = NAMES.flatMap(([a, name]) =>
  a?.trim() ? [{ address: a.trim(), name, category: CATEGORIES[name] ?? null }] : [],
);

/** The demo merchant the landing page shows, if configured. */
export const DEMO_MERCHANT = process.env.NEXT_PUBLIC_MERCHANT_GOOD?.trim() || null;

const pct = (bps: number) => bpsPercent(bps);

/** The main decline reason in a few words, for the strip a merchant sees right after the agent decides. */
export function declineShort(reason: string): string {
  const short: Record<string, string> = {
    written_off: "an earlier advance was written off",
    advance_exists: "an advance is still open",
    wash_share: "wash trading",
    too_few_sales: "too few sales yet",
    too_few_payers: "too few different buyers",
    payer_concentration: "one buyer makes most of the volume",
    insufficient_history: "not enough sales history yet",
    prior_delinquency: "an earlier advance fell behind",
    volume_too_low: "volume too low for the smallest advance",
    pool_capacity: "the pool can't fund it right now",
  };
  return short[reason] ?? "see the agent's reasons";
}

/**
 * A decline, in plain words: what happened, what it means, what to do. Specific and kind, never an apology.
 * `reason` is the main (first) reason the agent returned.
 */
export function declineCopy(reason: string, f: Features | null): string {
  switch (reason) {
    case "written_off":
      return "An earlier advance to this shop was written off, so Ahead can't offer another one.";
    case "advance_exists":
      return "You already have an advance open. A new offer becomes possible once it's repaid.";
    case "wash_share":
      return `Declined for wash trading. ${f ? pct(f.washShareBps) : "Over 30%"} of the volume came from buyers the shop's own wallet funded. Selling to yourself never counts toward an offer, however many sales it adds.`;
    case "too_few_sales":
      return `Not yet. ${f ? `${f.count30} ${f.count30 === 1 ? "sale" : "sales"}` : "Too few sales"} in the last 30 days; offers start at 10.`;
    case "too_few_payers":
      return `Not yet. ${f ? `${f.payers30} different ${f.payers30 === 1 ? "buyer" : "buyers"}` : "Too few buyers"} in 30 days; an offer needs at least 5.`;
    case "payer_concentration":
      return `Not yet. One buyer made ${f ? pct(f.topPayerShareBps) : "over half"} of your volume; no single buyer can be more than half.`;
    case "insufficient_history":
      return "Not yet. Tier C needs 10 sales on at least 2 different days in the last 30.";
    case "prior_delinquency":
      return "An earlier advance fell behind before it was repaid, so offers start a tier lower, and tier C can't get one.";
    case "volume_too_low":
      return "Not yet. Your own buyers' volume is too small for the smallest advance, 0.01 tUSD8. More sales raise it.";
    case "pool_capacity":
      return "The pool can't fund an advance right now. Request again once lenders deposit or advances are repaid.";
    default:
      return "The agent declined this request.";
  }
}

/** An error from the agent or the wallet, as what happened and what to do. */
export function errorCopy(code: string): string {
  switch (code) {
    case "unreachable":
      return "Can't reach the Ahead agent right now. Check your connection and retry.";
    case "index_stale":
    case "index_starting":
      return "The agent is catching up with the chain. Try again in a minute.";
    case "rpc_down":
      return "The agent can't reach Aevum right now. Try again in a minute.";
    case "rate_limited":
      return "You've requested 3 offers this hour. Your latest offer still stands; request again within the hour.";
    case "rate_limited_global":
      return "The agent is busy with other requests. Try again in a few minutes.";
    case "agent_expired":
    case "agent_expiring":
    case "agent_revoked":
    case "agent_mismatch":
    case "agent_missing":
      return "Offers are paused: the agent key isn't active. The pool owner can renew it.";
    case "request_expired":
    case "request_in_future":
      return "Your request's time didn't match the agent's clock. Check your computer's clock and request again.";
    case "request_replayed":
    case "bad_signature":
    case "wrong_signer":
    case "merchant_mismatch":
      return "The agent couldn't verify your signature. Request again and sign with this shop's wallet.";
    case "user_rejected":
      return "Your wallet rejected the signature. Nothing was sent.";
    default:
      return `The agent returned an error (${code}). Request again.`;
  }
}

/** Why the pool refused an acceptance, from its custom error, as what happened and what to do. */
export function acceptErrorCopy(errorName: string): string {
  switch (errorName) {
    case "OfferExpired":
      return "This offer expired before it reached a block. Request a new one.";
    case "NonceUsed":
      return "This offer was already used. Request a new one.";
    case "NotMerchant":
      return "Only the shop's own wallet can accept its offer. Switch to that wallet.";
    case "NotRegistered":
      return "This wallet isn't registered as a shop at the checkout yet. Register it, then accept.";
    case "AdvanceExists":
      return "You already have an advance open. A new one can start once it's repaid.";
    case "MerchantWrittenOff":
      return "An earlier advance to this shop was written off, so the pool won't fund another.";
    case "AgentExpired":
    case "AgentIsRevoked":
    case "WrongSigner":
      return "The agent's key behind this offer is no longer active. Request a new offer.";
    case "InsufficientLiquidity":
    case "OverExposure":
    case "OverDailyCap":
    case "OverPerMerchant":
      return "The pool can't fund this amount right now. Request a new offer; it will be sized to what the pool can cover.";
    case "EnforcedPause":
      return "The pool is paused. Accepting is off until the owner resumes it.";
    default:
      return `The pool refused the offer (${errorName}). Request a new one.`;
  }
}

/** Fee as basis points, from the amounts the contract recorded (nearest basis point). */
export function feeBpsOf(principal: bigint, fee: bigint): number {
  if (principal === 0n) return 0;
  return Number((fee * 10_000n + principal / 2n) / principal);
}

const STATE: Record<Advance["status"], TicketState> = {
  active: "active",
  delinquent: "behind",
  repaid: "repaid",
  written_off: "written_off",
};

/** The ticket for an accepted advance, from GET /merchants/:address/advance. */
export function ticketFromAdvance(merchant: string, a: Advance, decision: Decision | undefined): TicketModel {
  const principal = BigInt(a.principal);
  return {
    state: STATE[a.status],
    merchant,
    tier: decision?.tier ?? null,
    principal,
    owed: BigInt(a.owed),
    feeBps: decision?.terms?.feeBps ?? feeBpsOf(principal, BigInt(a.fee)),
    holdbackBps: a.holdbackBps,
    termDays: decision?.terms?.termDays ?? Math.round((a.termEnd - a.accepted.blockTime) / DAY),
    offerHash: a.offerHash,
    advanceId: a.advanceId,
    acceptTxHash: a.accepted.txHash,
    acceptedAt: a.accepted.blockTime,
    openedBlock: a.accepted.blockNumber,
    dueAt: a.termEnd,
    repaid: BigInt(a.repaid),
    repayments: a.repayments.map((r) => ({ amount: BigInt(r.amount), txHash: r.txHash, orderId: r.orderId, blockTime: r.blockTime })),
    closed: a.closed ? { blockNumber: a.closed.blockNumber, blockTime: a.closed.blockTime, txHash: a.closed.txHash } : undefined,
  };
}

/** The ticket for an open offer, from POST /offers or GET /offers/:merchant. Null if it isn't an offer. */
export function ticketFromOffer(merchant: string, r: OfferResult, accepting: boolean): TicketModel | null {
  if (r.decision !== "offer" || !r.offer || !r.offerHash) return null;
  const principal = BigInt(r.offer.principal);
  const owed = r.terms ? BigInt(r.terms.totalOwed) : principal + (principal * BigInt(r.offer.feeBps)) / 10_000n;
  return {
    state: accepting ? "accepting" : "offer",
    merchant,
    tier: r.tier ?? null,
    principal,
    owed,
    feeBps: r.offer.feeBps,
    holdbackBps: r.offer.holdbackBps,
    termDays: r.offer.termDays,
    offerHash: r.offerHash,
    expiresAt: r.offer.expiresAt,
    repaid: 0n,
    repayments: [],
  };
}

export interface Rung {
  tier: TierName;
  row: TierRow;
  /** This merchant reaches this rung now. */
  reached: boolean;
  salesMet: boolean;
  daysMet: boolean;
}

/**
 * The tier ladder, A at the top. `reached` is the tier the agent says the merchant would get now (it accounts
 * for history, which can drop a tier), so the ladder never disagrees with an offer.
 */
export function ladder(tiers: TierRow[], f: Features, tier: TierName | null): Rung[] {
  return tiers.map((row) => ({
    tier: row.tier,
    row,
    reached: row.tier === tier,
    salesMet: f.count30 >= row.minSales,
    daysMet: f.activeDays30 >= row.minDays,
  }));
}

/** The agent's wash floor (agent/src/underwriter/policy.ts FLOORS.maxWashBps): above it, every request is declined. */
export const MAX_WASH_BPS = 3_000;

/**
 * What's missing for the next rung up, in words: `3 more active days for tier C`. Null at tier A. With both
 * missing, sales come first.
 */
export function nextStep(tiers: TierRow[], f: Features, tier: TierName | null): string | null {
  // No amount of sales or days earns a tier while the wash share is over the floor: say that, not the gap.
  if (f.washShareBps > MAX_WASH_BPS) {
    return `No tier while wash trading: ${pct(f.washShareBps)} of volume came from buyers this shop funded (the limit is ${pct(MAX_WASH_BPS)})`;
  }
  const order = [...tiers].reverse(); // C, B, A
  const from = tier ? order.findIndex((t) => t.tier === tier) + 1 : 0;
  const next = order[from];
  if (!next) return null;
  const sales = next.minSales - f.count30;
  const days = next.minDays - f.activeDays30;
  const parts = [
    sales > 0 ? `${sales} more ${sales === 1 ? "sale" : "sales"}` : null,
    days > 0 ? `${days} more active ${days === 1 ? "day" : "days"}` : null,
  ].filter(Boolean);
  if (parts.length === 0) return null; // thresholds met; history or the floors hold it back
  return `${parts.join(" and ")} for tier ${next.tier}`;
}

/** The calendar footer's right label: `Tier A needs 7` (the next unmet day threshold) or `Tier A reached`. */
export function daysTarget(tiers: TierRow[], f: Features): string {
  if (f.washShareBps > MAX_WASH_BPS) return "No tier · wash trading";
  const unmet = [...tiers].reverse().find((t) => f.activeDays30 < t.minDays);
  return unmet ? `Tier ${unmet.tier} needs ${unmet.minDays}` : "Tier A reached";
}

/** Short terms for a rung: fee then holdback, `6% · 10%`. */
export const rungTerms = (r: TierRow) => `${bpsPercent(r.feeBps)} · ${bpsPercent(r.holdbackBps)}`;
