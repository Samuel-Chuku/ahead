import { keccak256, toHex } from "viem";
import type { Advance, Sale, TierName, TierRow } from "./agent.ts";
import { DAY, type TicketModel, type TicketRepayment } from "./ticket.ts";

/**
 * The landing page's replay and its research notes. Pure functions, no React, so each rule is tested on its own
 * (landing.test.ts).
 *
 * The hero replays the Ahead loop on the Advance Ticket: offer, accept, then sales repaying it one by one.
 * - When the demo merchant has a real advance, it replays that advance's real repayments.
 * - Before that, it is a worked example: the merchant's real sales on Aevum, with an advance sized the way the
 *   agent's policy sizes one from that history today. The page says which of the two it is showing.
 */

/** Share of organic volume advanced, per tier (agent/src/underwriter/policy.ts: 20% x the tier multiplier). */
const ADVANCE_BPS: Record<TierName, bigint> = { A: 2000n, B: 1500n, C: 1000n };
/** The agent rounds principals down to 0.01 tUSD8 and offers nothing under 0.05. */
const PRINCIPAL_STEP = 10_000n;
const PRINCIPAL_MIN = 50_000n;
/** Dust sales (under 0.01 tUSD8) count toward volume only, as in the agent. */
const DUST = 10_000n;

export interface ReplayPlan {
  kind: "real" | "example";
  /** The ticket at the moment of the offer: terms set, nothing repaid. */
  base: TicketModel;
  /** Oldest first: each step repays one more. */
  steps: TicketRepayment[];
  /** The ticket once every step has played. */
  final: TicketModel;
  /** Sales the example replays (the real ones on Aevum), for the counter under the ticket. */
  saleCount: number;
}

/** The principal the agent's policy would offer on `organic` volume at `tier`, or null under the minimum. */
export function examplePrincipal(organic: bigint, tier: TierName): bigint | null {
  const raw = (organic * ADVANCE_BPS[tier]) / 10_000n;
  const p = (raw / PRINCIPAL_STEP) * PRINCIPAL_STEP;
  return p < PRINCIPAL_MIN ? null : p;
}

/** A stable stand-in for an offer hash, so the example's barcode is drawn from its own terms. */
export function exampleHash(merchant: string, principal: bigint, tier: TierName): string {
  return keccak256(toHex(`ahead-example:${merchant.toLowerCase()}:${principal}:${tier}`));
}

/**
 * The worked example: the merchant's real sales, oldest first, each repaying its holdback against an advance
 * sized from the same history. Repaid is capped at owed, and the replay stops at the sale that closes it.
 */
export function examplePlan(merchant: string, salesNewestFirst: Sale[], tier: TierName, row: TierRow): ReplayPlan | null {
  const sales = [...salesNewestFirst].reverse();
  const organic = sales.reduce((s, x) => s + BigInt(x.amount), 0n);
  const principal = examplePrincipal(organic, tier);
  if (principal === null || sales.length === 0) return null;
  const fee = (principal * BigInt(row.feeBps)) / 10_000n;
  const owed = principal + fee;
  const first = sales[0]!;

  const steps: TicketRepayment[] = [];
  let repaid = 0n;
  for (const sale of sales) {
    if (repaid >= owed) break;
    const amount = BigInt(sale.amount);
    if (amount < DUST) continue;
    const holdback = (amount * BigInt(row.holdbackBps)) / 10_000n;
    const take = holdback > owed - repaid ? owed - repaid : holdback;
    if (take === 0n) continue;
    repaid += take;
    steps.push({ amount: take, txHash: sale.txHash, orderId: sale.orderId, blockTime: sale.blockTime });
  }

  const base: TicketModel = {
    state: "offer",
    merchant,
    tier,
    principal,
    owed,
    feeBps: row.feeBps,
    holdbackBps: row.holdbackBps,
    termDays: row.termDays,
    offerHash: exampleHash(merchant, principal, tier),
    repaid: 0n,
    repayments: [],
  };
  const acceptedAt = first.blockTime;
  const last = steps[steps.length - 1];
  const final: TicketModel = {
    ...base,
    state: repaid >= owed ? "repaid" : "active",
    acceptedAt,
    dueAt: acceptedAt + row.termDays * DAY,
    repaid,
    repayments: steps,
    closed: repaid >= owed && last ? { blockNumber: 0, blockTime: last.blockTime, txHash: last.txHash } : undefined,
  };
  return { kind: "example", base, steps, final, saleCount: steps.length };
}

/** The real advance, replayed: its own terms, then its real repayments in order, ending where it stands now. */
export function realPlan(final: TicketModel): ReplayPlan {
  const base: TicketModel = { ...final, state: "offer", repaid: 0n, repayments: [], closed: undefined };
  return { kind: "real", base, steps: final.repayments, final, saleCount: final.repayments.length };
}

/** The ticket after `n` steps have played. The last step lands on the plan's final state. */
export function frameAt(plan: ReplayPlan, n: number): TicketModel {
  if (n >= plan.steps.length) return plan.final;
  const repayments = plan.steps.slice(0, n);
  const repaid = repayments.reduce((s, r) => s + r.amount, 0n);
  return { ...plan.final, state: "active", repaid, repayments, closed: undefined };
}

/** The demo merchant's advance, if it has one worth replaying (any accepted advance). */
export const hasRealAdvance = (a: Advance | null | undefined): a is Advance => Boolean(a && a.accepted);

// ---- Research notes ---------------------------------------------------------------------------------------

export interface Source {
  n: number;
  /** What the note says, in the page's words. */
  claim: string;
  publisher: string;
  title: string;
  date: string;
  url: string;
}

/**
 * Every figure on the landing page traces to one of these. Each was checked against the source itself on
 * 8 Dec 2026; the quoted figure appears in the linked document.
 */
export const SOURCES: Source[] = [
  {
    n: 1,
    claim: "$4.0 trillion MSME finance gap in 2023, about 11% of GDP, 38% of demand unmet, across 114 emerging and developing economies. Sub-Saharan Africa has the lowest private credit, 23% of GDP.",
    publisher: "IFC (World Bank Group)",
    title: "MSME Finance Gap: Estimate and Evolution of the Financing Gap for MSMEs in Emerging Markets and Developing Economies",
    date: "2026",
    url: "https://www.ifc.org/en/insights-reports/2026/msme-finance-gap-in-emerging-markets-and-developing-economies",
  },
  {
    n: 2,
    claim: "41,543,028 MSMEs in Nigeria, 49.78% of GDP. SMEs' main source of capital was personal savings (68.3%); bank credit was 21.6%.",
    publisher: "National Bureau of Statistics and SMEDAN",
    title: "National Survey of Micro, Small and Medium Enterprises (MSMEs) 2017",
    date: "2019",
    url: "https://nigerianstat.gov.ng/download/966",
  },
  {
    n: 3,
    claim: "Average maximum lending rate 32.62% and average prime lending rate 19.04% in September 2026, from CBN data.",
    publisher: "ThisDay",
    title: "Despite Cut in MPR, Average Maximum Lending Rate Rises to 32.62%",
    date: "26 Oct 2026",
    url: "https://www.thisdaylive.com/2026/10/26/despite-cut-in-mpr-average-maximum-lending-rate-rises-to-32-62/",
  },
  {
    n: 4,
    claim: "Monetary Policy Rate retained at 23.00%; headline inflation 14.06% in October 2026.",
    publisher: "Central Bank of Nigeria",
    title: "Monetary Policy Communiqué No. 165",
    date: "24 Nov 2026",
    url: "https://www.cbn.gov.ng/Out/2026/CCD/MPC%20Communique%20No%20165%20of%20November%202026.pdf",
  },
  {
    n: 5,
    claim: "More than $5.1 billion distributed to merchants through Shopify Capital since 2016.",
    publisher: "Shopify",
    title: "How we're $mashing one of the biggest barriers to entrepreneurship",
    date: "23 Apr 2024",
    url: "https://www.shopify.com/news/capital",
  },
  {
    n: 6,
    claim: "Stripe Capital deducts a fixed percentage of sales until the balance is paid, for one flat fee.",
    publisher: "Stripe",
    title: "Stripe Capital",
    date: "Accessed 8 Dec 2026",
    url: "https://stripe.com/capital",
  },
  {
    n: 7,
    claim: "Sub-Saharan Africa's crypto economy grew 13.4% to $101 billion; Nigeria's reached $38.1 billion (July 2025 to June 2026).",
    publisher: "Chainalysis",
    title: "South Africa Leads Sub-Saharan Africa's 13.4% Crypto Growth",
    date: "29 Oct 2026",
    url: "https://www.chainalysis.com/blog/sub-saharan-africa-crypto-adoption-2026/",
  },
];
