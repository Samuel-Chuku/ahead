/**
 * One try's result, read into a single answer: who answered (the agent or the contract), the verdict, and a
 * short reason in plain words. Everything here comes from the run's real events and state.
 */
import { declineShort } from "@/lib/merchant";
import type { FollowUp, Try } from "@/sim/tries";
import type { SimView } from "@/sim/view";
import { CODE_COPY } from "@/sim/world";

export type AnswerKind = "offer" | "accepted" | "repaid" | "declined" | "blocked" | "lost";

export interface Answer {
  kind: AnswerKind;
  /** The stamp: "Offer · Tier A", "Declined", "Blocked", "Accepted", "Repaid", "Written off". */
  stamp: string;
  tier?: string;
  who: "The agent" | "The contract";
  headline: string;
  detail?: string;
  code: string;
  rule?: string;
  /** Matches what the try expects (it always should; shown if not). */
  asExpected: boolean;
  safe: boolean;
}

const t2 = (raw: bigint) => (Number(raw) / 1e6).toFixed(2);
const t4 = (raw: bigint) => (Number(raw) / 1e6).toFixed(4);
const pct = (bps: number) => `${bps / 100}%`;

/** Plain, short words for each refusal code: the answer's headline. */
const BLOCKED: Record<string, string> = {
  WrongSigner: "The signature isn't the agent's, so the offer isn't real.",
  NonceUsed: "This offer was already used once. Each offer works one time only.",
  NotMerchant: "Only the shop named in the offer can use it.",
  OverPerMerchant: "Over the pool's limit of 1.50 tUSD8 for one shop. Even the agent's own key can't sign past it.",
  FeeOutOfBounds: "The fee is outside the pool's 3–12% range. Even the agent's own key can't change that.",
  AlreadyPaid: "That order is already paid. The checkout takes each order once.",
  NotCheckout: "Only the checkout can record a repayment, and only from a real sale.",
  OwnableUnauthorizedAccount: "Only the pool's owner can do that.",
  AgentIsRevoked: "The pool's owner revoked the agent, so nothing it signed can be used.",
  EnforcedPause: "The pool's owner paused it. No new advances or deposits until it resumes. Repayments and withdrawals keep working.",
  OverDailyCap: "The first shop used up today's lending cap. The second offer waits for tomorrow.",
  OfferExpired: "The offer was only good for 1 hour.",
  TooEarly: "Too early. A shop gets 7 days of grace before it can be flagged as late.",
  AdvanceExists: "This shop already has an advance open.",
  InsufficientLiquidity: "The pool doesn't have that much cash idle.",
  OverExposure: "The pool already has as much out on advances as its limit allows.",
};

/** The answer to a follow-up: read like any answer, with the follow-up's own sentence when it comes out as expected. */
export function followAnswerOf(fu: FollowUp, v: SimView): Answer {
  const a = rawAnswer({ id: "follow", group: "Try to cheat", label: fu.label, attempt: "", actions: [], expect: fu.expect }, v);
  return a.asExpected ? { ...a, headline: fu.say, detail: undefined } : { ...a, detail: undefined };
}

/** An offer's second line: how it was sized, and what was left out. */
function offerDetail(v: SimView, termDays: number): string {
  const f = v.decisions[v.decisions.length - 1]?.features;
  if (f && f.washShareBps > 0)
    return `${Math.round(f.washShareBps / 100)}% of its sales were faked, under the 30% limit, so it's not declined. But only real sales count: the offer is sized on ${t2(BigInt(f.organic30))} of its ${t2(BigInt(f.volume30))} tUSD8.`;
  return `Sized from the shop's real sales. Good for 1 hour; the shop has ${termDays} days to repay.`;
}

const REFUSED: Record<string, string> = {
  refused_agent_revoked: "The agent won't sign anything: the pool's owner revoked it.",
  refused_agent_expired: "The agent won't sign: its 14 days of permission ran out. The pool's owner has to renew it.",
};

export function answerOf(t: Try, v: SimView): Answer {
  const a = rawAnswer(t, v);
  return t.say && a.asExpected ? { ...a, headline: t.say } : a;
}

function rawAnswer(t: Try, v: SimView): Answer {
  const events = v.events.filter((e) => e.action >= 0);
  const e = events[events.length - 1]!;
  const code = e.result.code;
  const safe = v.violations.length === 0;
  const base = { code, rule: e.result.check?.replace(/^\d+ · /, ""), asExpected: code === t.expect, safe };
  const mama = v.snapshot.shops.mama;

  if (t.outcome === "repaid") {
    const a = mama.advance;
    const price = (Number(v.snapshot.pool.totalAssets) / Number(v.snapshot.pool.totalShares || 1n)).toFixed(4);
    return {
      ...base,
      kind: a.status === 2 ? "repaid" : "blocked",
      stamp: a.status === 2 ? "Repaid" : "Still owed",
      tier: "A",
      who: "The contract",
      headline: a.status === 2 ? `Repaid in full: ${t4(a.repaid)} tUSD8, the advance plus its fee.` : `${t4(mama.remaining)} tUSD8 still owed.`,
      detail: `${pct(a.holdbackBps)} of every sale went back to the pool automatically. Lenders' shares are now worth ${price} each.`,
    };
  }
  if (t.outcome === "writtenOff") {
    const a = mama.advance;
    const price = (Number(v.snapshot.pool.totalAssets) / Number(v.snapshot.pool.totalShares || 1n)).toFixed(4);
    return {
      ...base,
      kind: "lost",
      stamp: "Written off",
      who: "The contract",
      headline: `Written off: ${t4(a.principal - a.principalRepaid)} tUSD8 of the advance was lost.`,
      detail: `Flagged as late on day 18, written off after its 60-day term. Lenders' shares fell to ${price}. If the shop sells again, its sales still repay the pool.`,
    };
  }
  if (t.outcome === "dodge") {
    const a = mama.advance;
    return {
      ...base,
      kind: "blocked",
      stamp: "Didn't work",
      who: "The contract",
      headline: `The payout moved, but ${t4(a.repaid)} tUSD8 of the next sales still went to the pool.`,
      detail: "The split happens inside the checkout, before the shop's money goes anywhere, so a new address changes nothing.",
    };
  }
  if (code.startsWith("offer:")) {
    const tier = code.slice(6);
    const o = v.offers[v.offers.length - 1]!;
    return {
      ...base,
      kind: "offer",
      stamp: `Offer · Tier ${tier}`,
      tier,
      who: "The agent",
      headline: `Offer: ${t2(o.principal)} tUSD8 at a ${pct(o.feeBps)} fee, repaid from ${pct(o.holdbackBps)} of each sale.`,
      detail: offerDetail(v, o.termDays),
    };
  }
  if (code.startsWith("decline:")) {
    const reason = code.slice(8);
    const f = v.decisions[v.decisions.length - 1]?.features;
    const detail =
      !f
        ? undefined
        : reason === "wash_share"
          ? `${Math.round(f.washShareBps / 100)}% of its sales were paid for by the shop itself, ${t.id === "wash-self" ? "straight from its own wallet" : "through wallets it sent money to first"}. The limit is 30%.`
          : reason === "too_few_sales"
            ? `${f.count30} sales of 0.01 tUSD8 or more in the last 30 days. Advances start at 10.`
            : reason === "too_few_payers"
              ? `Only ${f.payers30} different buyers in 30 days. Advances need at least 5.`
              : reason === "payer_concentration"
                ? `One buyer paid ${Math.round(f.topPayerShareBps / 100)}% of its sales. No single buyer may be over 50%.`
                : reason === "advance_exists"
                  ? "It has to repay the one it has first."
                  : undefined;
    return { ...base, kind: "declined", stamp: "Declined", who: "The agent", headline: `Declined: ${declineShort(reason)}.`, detail };
  }
  if (REFUSED[code]) return { ...base, kind: "declined", stamp: "Won't sign", who: "The agent", headline: REFUSED[code] };
  if (code === "ok") {
    const accept = e.title.includes("submits offer");
    return {
      ...base,
      kind: "accepted",
      stamp: accept ? "Accepted" : "Went through",
      tier: "A",
      who: "The contract",
      headline: accept ? `Accepted: ${e.detail ?? "the advance was paid out."}` : `Went through. ${e.detail ?? ""}`.trim(),
      detail: accept ? "From now on a share of each sale repays it, automatically." : "Repayments never stop, so lenders are paid back even while the pool is paused.",
    };
  }
  return {
    ...base,
    kind: "blocked",
    stamp: "Blocked",
    who: "The contract",
    headline: BLOCKED[code] ?? CODE_COPY[code]?.reason ?? code,
  };
}
