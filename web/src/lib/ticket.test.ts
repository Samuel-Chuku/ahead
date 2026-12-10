import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cellRepayments, closedLabel, DAY, dayOfTerm, filledCells, hashBits, paceLabel, projection, type TicketModel, type TicketRepayment } from "./ticket.ts";

const T0 = Date.UTC(2026, 11, 1, 12) / 1000; // accepted 1 Dec, 12:00 UTC
const OWED = 1_060_000n;
const rep = (amount: bigint, day: number, i = 0): TicketRepayment => ({ amount, txHash: `0x${i}`, orderId: `0x${i}`, blockTime: T0 + day * DAY });

const model = (o: Partial<TicketModel> = {}): TicketModel => ({
  state: "active", merchant: "0x4b11c2d7e51a5e6b0f4b2a1fd6c7e8f9a0b137c2", tier: "A", principal: 1_000_000n, owed: OWED,
  feeBps: 600, holdbackBps: 1000, termDays: 60, offerHash: `0x${"ab".repeat(32)}`, acceptedAt: T0, dueAt: T0 + 60 * DAY,
  repaid: 0n, repayments: [], ...o,
});

describe("meter cells", () => {
  it("a cell fills only when its whole band is repaid", () => {
    assert.equal(filledCells(0n, OWED, 40), 0);
    assert.equal(filledCells(26_499n, OWED, 40), 0); // one cell is 26,500
    assert.equal(filledCells(26_500n, OWED, 40), 1);
    assert.equal(filledCells(404_000n, OWED, 40), 15);
    assert.equal(filledCells(1_059_999n, OWED, 40), 39); // the last cell waits for the last unit
    assert.equal(filledCells(OWED, OWED, 40), 40);
    assert.equal(filledCells(404_000n, OWED, 20), 7);
    assert.equal(filledCells(5n, 0n, 40), 0);
  });

  it("each cell lists the repayments whose money lands in it, small and large", () => {
    const a = rep(8_000n, 1, 1); // inside cell 0
    const b = rep(30_000n, 2, 2); // finishes cell 0, runs into cell 1
    const c = rep(60_000n, 3, 3); // finishes cell 1, fills cells 2, into 3
    const cells = cellRepayments([a, b, c], OWED, 40);
    assert.deepEqual(cells[0], [a, b]);
    assert.deepEqual(cells[1], [b, c]);
    assert.deepEqual(cells[2], [c]);
    assert.deepEqual(cells[3], [c]);
    assert.deepEqual(cells[4], []);
  });
});

describe("pace", () => {
  it("on pace at 80% of expected or more, behind below, with the day of the term", () => {
    const now = T0 + 12 * DAY; // day 13; expected = 1.06 × 12/60 = 0.212, 80% of it = 0.1696
    assert.equal(paceLabel(model({ repaid: 169_600n }), now), "On pace · day 13 of 60");
    assert.equal(paceLabel(model({ repaid: 169_599n }), now), "Behind pace · day 13 of 60");
    assert.equal(paceLabel(model(), T0), "On pace · day 1 of 60");
    assert.equal(dayOfTerm(T0, 60, T0 + 90 * DAY), 60);
  });

  it("once closed it says how long repayment took", () => {
    const closed = { blockNumber: 1, txHash: "0x1", blockTime: T0 + 40 * DAY + 5 };
    assert.equal(paceLabel(model({ state: "repaid", repaid: OWED, closed }), T0 + 50 * DAY), "Repaid in 41 days");
    assert.equal(closedLabel(model({ state: "repaid", repaid: OWED, closed })), "Repaid 20 days early");
    assert.equal(closedLabel(model({ state: "repaid", closed: { ...closed, blockTime: T0 + 60 * DAY } })), "Repaid on the due date");
    assert.equal(closedLabel(model({ state: "repaid", closed: { ...closed, blockTime: T0 + 61 * DAY } })), "Repaid 1 day late");
  });
});

describe("projection", () => {
  it("waits for 3 days of history, and says so when nothing came back in 7 days", () => {
    assert.equal(projection(model(), T0 + 2 * DAY), "Projection after 3 days of sales");
    assert.equal(projection(model({ repaid: 8_000n, repayments: [rep(8_000n, 1)] }), T0 + 9 * DAY), "No sales repaid in the last 7 days");
  });

  it("remaining over the average daily repaid in the last 7 days, as a date", () => {
    // 0.0707 a day on days 2 to 8 = 0.4949 in the last 7 days; 0.5651 remaining ÷ 0.0707 a day = 7.99 days
    // after 9 Dec 12:00 → 17 Dec 11:50.
    const repayments = Array.from({ length: 7 }, (_, i) => rep(70_700n, i + 2, i));
    const m = model({ repaid: 494_900n, repayments });
    assert.equal(projection(m, T0 + 8 * DAY), "At this pace: repaid by 17 Dec");
    // A repayment exactly 7 days old is outside the window: only days 3 to 8 count (0.4242), so 9.33 days → 18 Dec.
    const edge = Array.from({ length: 7 }, (_, i) => rep(70_700n, i + 1, i));
    assert.equal(projection(model({ repaid: 494_900n, repayments: edge }), T0 + 8 * DAY), "At this pace: repaid by 18 Dec");
    // On day 4, the average uses the 4 days so far, not 7: 0.08 over 4 days, 0.98 remaining → 49 days → 23 Jan.
    const early = model({ repaid: 80_000n, repayments: [rep(40_000n, 1), rep(40_000n, 3)] });
    assert.equal(projection(early, T0 + 4 * DAY), "At this pace: repaid by 23 Jan");
    // Paying early shrinks what's left but isn't pace: 0.49 left at the same 0.02 a day → 24.5 days → 30 Dec.
    const paid = model({ repaid: 570_000n, repayments: [...early.repayments, { ...rep(490_000n, 3, 9), orderId: null }] });
    assert.equal(projection(paid, T0 + 4 * DAY), "At this pace: repaid by 30 Dec");
  });
});

describe("barcode", () => {
  it("256 bars from a 32-byte hash, most significant bit first", () => {
    const bits = hashBits(`0x8${"0".repeat(62)}1`);
    assert.equal(bits.length, 256);
    assert.equal(bits[0], true);
    assert.equal(bits[1], false);
    assert.equal(bits[255], true);
    assert.equal(bits.filter(Boolean).length, 2);
  });
});
