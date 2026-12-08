"use client";

import { AgentLogView } from "@/components/agent/AgentLog";
import { DecidingStrip, DecisionResultStrip } from "@/components/agent/DecisionStrip";
import type { Decision, Features, OfferResult } from "@/lib/agent";

/*
 * Fixture decisions for looking at the cards: not real. The merchants are the two demo shops so the names
 * show; the hashes are made up.
 */
const GOOD = process.env.NEXT_PUBLIC_MERCHANT_GOOD || "0x93abb2B23159f3180257BEa2e35a46BAE18574d7";
const WASH = process.env.NEXT_PUBLIC_MERCHANT_WASH || "0x7edDd5C0e261c134E10A900C383d6F6B283F2B7D";
const T = Date.UTC(2026, 11, 9, 14, 2, 31) / 1000;

const features = (o: Partial<Features>): Features => ({
  count30: 46, activeDays30: 9, payers30: 6, volume30: "4950000", washShareBps: 0, topPayerShareBps: 1800, writtenOff: false, delinquentThenClosed: false, ...o,
});

const decisions: Decision[] = [
  {
    id: 4, merchant: WASH, createdAt: T, asOfBlock: 4_690_118, decision: "decline", reasons: ["wash_share"], tier: null, terms: null,
    features: features({ count30: 24, activeDays30: 6, payers30: 3, volume30: "1440000", washShareBps: 6800, topPayerShareBps: 4100 }),
    rationale: "Declined. 68% of this shop's 30-day volume came from buyers its own wallet funded, which is over the 30% limit, so that volume can't count toward an offer.",
    rationaleSource: "llm", offerHash: null, acceptTxHash: null,
  },
  {
    id: 3, merchant: GOOD, createdAt: T - 3600, asOfBlock: 4_689_900, decision: "offer", reasons: [], tier: "A",
    terms: { principal: "1000000", feeBps: 600, holdbackBps: 1000, termDays: 60, fee: "60000", totalOwed: "1060000" },
    features: features({}),
    rationale: "Offer of 1.00 tUSD8 at tier A: 46 sales from 6 buyers over 9 active days. Fee 6% (1.06 tUSD8 owed in total), repaid by a 10% holdback on each sale, over 60 days.",
    rationaleSource: "template", offerHash: "0x9f3a000000000000000000000000000000000000000000000000000000c21e",
    acceptTxHash: "0x5d2e00000000000000000000000000000000000000000000000000000000d04e",
  },
  {
    id: 2, merchant: GOOD, createdAt: T - 86_400 * 3, asOfBlock: 4_660_000, decision: "decline", reasons: ["too_few_sales"], tier: null, terms: null,
    features: features({ count30: 7, activeDays30: 2, payers30: 5, volume30: "560000", topPayerShareBps: 2400 }),
    rationale: "Not yet: 7 sales in the last 30 days, and offers start at 10.", rationaleSource: "llm", offerHash: null, acceptTxHash: null,
  },
];

/** The merchant page's strips: while the agent decides, then an offer and a decline as they land. */
const offerResult: OfferResult = {
  decisionId: 3, decision: "offer", reasons: [], tier: "A", asOfBlock: 4_689_900, rationale: null,
  terms: { principal: "1000000", feeBps: 600, holdbackBps: 1000, termDays: 60, fee: "60000", totalOwed: "1060000" },
};
const declineResult: OfferResult = { decisionId: 4, decision: "decline", reasons: ["wash_share"], asOfBlock: 4_690_118, rationale: null };

export function AgentPreview() {
  return (
    <>
      <section style={{ display: "grid", gap: 16, maxWidth: 720, padding: "32px 32px 0" }} aria-label="Merchant page strips">
        <DecidingStrip />
        <DecisionResultStrip result={offerResult} />
        <DecisionResultStrip result={declineResult} />
      </section>
      <AgentLogView decisions={decisions} agentStatus="ok" />
    </>
  );
}
