import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Advance, Features, TierRow } from "./agent.ts";

const GOOD = "0x4b11c2d7e51a5e6b0f4b2a1fd6c7e8f9a0b137c2";
process.env.NEXT_PUBLIC_MERCHANT_GOOD = GOOD.toUpperCase().replace("0X", "0x");
process.env.NEXT_PUBLIC_MERCHANT_WASH = "0x00000000000000000000000000000000000000aa";
const m = await import("./merchant.ts");

const TIERS: TierRow[] = [
  { tier: "A", minSales: 40, minDays: 7, feeBps: 600, holdbackBps: 1000, termDays: 60 },
  { tier: "B", minSales: 20, minDays: 4, feeBps: 900, holdbackBps: 1500, termDays: 45 },
  { tier: "C", minSales: 10, minDays: 2, feeBps: 1200, holdbackBps: 2000, termDays: 30 },
];
const f = (o: Partial<Features> = {}): Features => ({
  count30: 0, activeDays30: 0, payers30: 0, volume30: "0", washShareBps: 0, topPayerShareBps: 0, writtenOff: false, delinquentThenClosed: false, ...o,
});

describe("merchant names", () => {
  it("come from the fixed map whatever the case, and unknown addresses have none", () => {
    assert.equal(m.merchantName(GOOD), "Mama's Provisions");
    assert.equal(m.merchantName("0x00000000000000000000000000000000000000AA"), "Bright Star Gadgets");
    assert.equal(m.merchantName("0x00000000000000000000000000000000000000bb"), null);
  });
});

describe("tier ladder", () => {
  it("marks the rung the agent reaches and each requirement met or not", () => {
    const rungs = m.ladder(TIERS, f({ count30: 46, activeDays30: 5 }), "B");
    assert.deepEqual(rungs.map((r) => [r.tier, r.reached, r.salesMet, r.daysMet]), [
      ["A", false, true, false],
      ["B", true, true, true],
      ["C", false, true, true],
    ]);
  });

  it("says what's missing for the next rung up, sales first, and nothing at tier A", () => {
    assert.equal(m.nextStep(TIERS, f({ count30: 12, activeDays30: 1 }), null), "1 more active day for tier C");
    assert.equal(m.nextStep(TIERS, f({ count30: 3, activeDays30: 0 }), null), "7 more sales and 2 more active days for tier C");
    assert.equal(m.nextStep(TIERS, f({ count30: 46, activeDays30: 5 }), "B"), "2 more active days for tier A");
    // Over the wash floor no tier is reachable, however close the counts are.
    assert.equal(
      m.nextStep(TIERS, f({ count30: 9, activeDays30: 1, washShareBps: 10_000 }), null),
      "No tier while wash trading: 100% of volume came from buyers this shop funded (the limit is 30%)",
    );
    assert.notEqual(m.nextStep(TIERS, f({ count30: 9, activeDays30: 1, washShareBps: 3_000 }), null)?.startsWith("No tier"), true);
    assert.equal(m.nextStep(TIERS, f({ count30: 46, activeDays30: 9 }), "A"), null);
    // Thresholds met but history holds the tier back: no "more" to ask for.
    assert.equal(m.nextStep(TIERS, f({ count30: 46, activeDays30: 9 }), "B"), null);
  });

  it("the calendar names the next unmet day threshold", () => {
    assert.equal(m.daysTarget(TIERS, f({ activeDays30: 1 })), "Tier C needs 2");
    assert.equal(m.daysTarget(TIERS, f({ activeDays30: 5 })), "Tier A needs 7");
    assert.equal(m.daysTarget(TIERS, f({ activeDays30: 7 })), "Tier A reached");
    assert.equal(m.daysTarget(TIERS, f({ activeDays30: 1, washShareBps: 10_000 })), "No tier · wash trading");
    assert.equal(m.rungTerms(TIERS[0]!), "6% · 10%");
  });
});

describe("declines and errors", () => {
  it("are specific, with the merchant's own numbers", () => {
    assert.equal(
      m.declineCopy("wash_share", f({ washShareBps: 3100 })),
      "Declined for wash trading. 31% of the volume came from buyers the shop's own wallet funded. Selling to yourself never counts toward an offer, however many sales it adds.",
    );
    assert.equal(m.declineCopy("too_few_sales", f({ count30: 1 })), "Not yet. 1 sale in the last 30 days; offers start at 10.");
    assert.match(m.errorCopy("rate_limited"), /3 offers this hour/);
    for (const text of [m.declineCopy("pool_capacity", null), m.errorCopy("unreachable"), m.errorCopy("whatever")]) {
      assert.doesNotMatch(text, /—|sorry|oops/i);
    }
  });
});

describe("ticket from the agent's data", () => {
  it("an advance becomes the ticket: amounts exact, term from the dates, fee from the amounts", () => {
    const a: Advance = {
      advanceId: "3", offerHash: "0xab", principal: "1000000", fee: "60000", owed: "1060000", repaid: "13000", remaining: "1047000",
      holdbackBps: 1000, termEnd: 1_000_000 + 60 * 86_400, status: "delinquent",
      accepted: { txHash: "0xacc", blockNumber: 4_531_980, blockTime: 1_000_000, logIndex: 0 },
      closed: null, delinquent: null, writtenOff: null,
      repayments: [{ txHash: "0xr1", blockNumber: 1, blockTime: 1_000_100, logIndex: 0, amount: "13000", remaining: "1047000", orderId: "0xo1" }],
    };
    const t = m.ticketFromAdvance(GOOD, a, undefined);
    assert.equal(t.state, "behind");
    assert.equal(t.owed, 1_060_000n);
    assert.equal(t.repaid, 13_000n);
    assert.equal(t.feeBps, 600);
    assert.equal(t.termDays, 60);
    assert.equal(t.openedBlock, 4_531_980);
    assert.deepEqual(t.repayments, [{ amount: 13_000n, txHash: "0xr1", orderId: "0xo1", blockTime: 1_000_100 }]);
    assert.equal(m.feeBpsOf(990_000n, 59_400n), 600);
  });

  it("an open offer becomes the offer ticket; a decline doesn't", () => {
    const offer = {
      decisionId: 1, decision: "offer" as const, reasons: [], tier: "A" as const, asOfBlock: 1, rationale: null, offerHash: "0x9f", signature: "0xs",
      offer: { merchant: GOOD, principal: "990000", feeBps: 600, holdbackBps: 1000, termDays: 60, nonce: "1", expiresAt: 123 },
      terms: { principal: "990000", feeBps: 600, holdbackBps: 1000, termDays: 60, fee: "59400", totalOwed: "1049400" },
    };
    const t = m.ticketFromOffer(GOOD, offer, false)!;
    assert.equal(t.state, "offer");
    assert.equal(t.owed, 1_049_400n);
    assert.equal(t.expiresAt, 123);
    assert.equal(m.ticketFromOffer(GOOD, offer, true)!.state, "accepting");
    assert.equal(m.ticketFromOffer(GOOD, { ...offer, decision: "decline", offer: undefined }, false), null);
  });
});
