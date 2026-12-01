import { describe, expect, it } from "vitest";
import { computeFeatures, DAY } from "../src/underwriter/features";
import { BASE_TIME, DEP, FakeChain, addr } from "./helpers/fakeChain";
import { rig } from "./helpers/setup";

const M = addr(0x111);
const PAYOUT = addr(0x112);
const P = [1, 2, 3, 4, 5, 6].map((i) => addr(0x200 + i));
const TREASURY = addr(0x300);
const SPH = 3600; // one block per hour in these fixtures

/**
 * Day 0 of the fixtures: a UTC midnight 50 days after BASE_TIME, so every fixture block (1 h apart) lies
 * after the fake deploy block (1000) and day offsets map to whole UTC days.
 */
const DAY0 = Math.ceil(BASE_TIME / DAY) * DAY + 50 * DAY;
/** The block nearest to `hour`:00 UTC on day `d` (blocks are 1 h apart, so it stays inside that day). */
const at = (d: number, hour = 12) => BigInt(Math.round((DAY0 + d * DAY + hour * 3600 - BASE_TIME) / SPH));

async function features(chain: FakeChain, merchant = M) {
  const r = rig({ chain });
  await r.indexer.syncTo();
  const head = r.indexer.safeHead!;
  return computeFeatures(r.store, merchant, { time: chain.time(head), block: Number(head) });
}

/** Chain whose safe head is at day 40, 12:00 UTC, with merchant M registered at deploy (payout = M). */
function chainAtDay40(): FakeChain {
  const c = new FakeChain(at(40) + 2n);
  c.secondsPerBlock = SPH;
  c.registered(DEP.deployBlock, M);
  return c;
}

describe("Features", () => {
  it("exact volume, count, payers, top share and active days over the 7- and 30-day windows", async () => {
    const c = chainAtDay40();
    // Day 5 is outside the 30-day window (window starts after day 10, 12:00).
    c.paid(at(5), M, P[0]!, 999_000n);
    // Inside 30 days, outside 7: days 15, 15, 20.
    c.paid(at(15, 9), M, P[0]!, 50_000n);
    c.paid(at(15, 18), M, P[1]!, 30_000n);
    c.paid(at(20), M, P[2]!, 20_000n);
    // Inside 7 days: days 35 and 39.
    c.paid(at(35), M, P[0]!, 100_000n);
    c.paid(at(39), M, P[3]!, 40_000n);
    const f = await features(c);
    expect(f).toMatchObject({
      volume30: "240000",
      volume7: "140000",
      count30: 5,
      count7: 2,
      payers30: 4,
      activeDays30: 4, // days 15, 20, 35, 39
      topPayerShareBps: 6250, // payer P[0] paid 150,000 of 240,000
      washVolume30: "0",
      washShareBps: 0,
      organic30: "240000",
      writtenOff: false,
      delinquentThenClosed: false,
    });
    expect(f.asOfTime).toBe(c.time(c.head - 2n));
  });

  it("wash share is by volume: funded payers and self-pay (merchant's own addresses) both count", async () => {
    const c = new FakeChain(at(40) + 2n);
    c.secondsPerBlock = SPH;
    c.registered(DEP.deployBlock, M, PAYOUT);
    c.transfer(at(2), M, P[0]!, 500_000n); // funding edge M -> P0, before the 30-day window: still counts
    c.paid(at(30), M, P[0]!, 60_000n); // funded payer
    c.paid(at(31), M, PAYOUT, 30_000n); // self-pay from the payout address, no funding edge
    c.paid(at(31, 14), M, M, 10_000n); // self-pay from the merchant address
    c.paid(at(32), M, P[1]!, 100_000n); // organic
    const f = await features(c);
    expect(f.volume30).toBe("200000");
    expect(f.washVolume30).toBe("100000");
    expect(f.washShareBps).toBe(5000);
    expect(f.organic30).toBe("100000");
  });

  it("dust (under 0.01 tUSD8) counts toward volume but not toward count, active days or payers", async () => {
    const c = chainAtDay40();
    c.paid(at(30), M, P[0]!, 10_000n); // exactly 0.01: not dust
    for (let d = 31; d <= 39; d++) c.paid(at(d), M, P[1 + (d % 5)]!, 9_999n); // 9 dust sales, 9 days, 5 payers
    const f = await features(c);
    expect(f.volume30).toBe((10_000 + 9 * 9_999).toString());
    expect(f.count30).toBe(1);
    expect(f.payers30).toBe(1);
    expect(f.activeDays30).toBe(1);
    expect(f.count7).toBe(0);
  });

  it("only the merchant's own sales count, and the window edge is exclusive at -30 days", async () => {
    const c = chainAtDay40();
    c.registered(DEP.deployBlock, addr(0x999));
    c.paid(at(20), addr(0x999), P[0]!, 777_000n); // another merchant
    // Exactly 30 days before the safe head: just outside; 1 hour later: inside.
    const head = c.head - 2n;
    c.paid(head - 720n, M, P[0]!, 11_000n);
    c.paid(head - 719n, M, P[1]!, 22_000n);
    const f = await features(c);
    expect(f.volume30).toBe("22000");
    expect(f.count30).toBe(1);
  });

  it("reads history: any WrittenOff, and a Delinquent advance that later closed", async () => {
    const c = chainAtDay40();
    c.poolEvent(at(10), "Delinquent", { advanceId: 1n, merchant: M });
    c.poolEvent(at(12), "AdvanceClosed", { advanceId: 1n, merchant: M });
    const f = await features(c);
    expect(f.delinquentThenClosed).toBe(true);
    expect(f.writtenOff).toBe(false);

    const c2 = chainAtDay40();
    c2.poolEvent(at(10), "Delinquent", { advanceId: 1n, merchant: M }); // never closed
    c2.poolEvent(at(11), "AdvanceClosed", { advanceId: 2n, merchant: M }); // a different advance
    c2.poolEvent(at(12), "WrittenOff", { advanceId: 3n, merchant: addr(0x999), principalLost: 1n }); // someone else
    const f2 = await features(c2);
    expect(f2.delinquentThenClosed).toBe(false);
    expect(f2.writtenOff).toBe(false);

    // Delinquent, then written off (not closed): a write-off, not a "delinquent then closed".
    const c4 = chainAtDay40();
    c4.poolEvent(at(10), "Delinquent", { advanceId: 1n, merchant: M });
    c4.poolEvent(at(20), "WrittenOff", { advanceId: 1n, merchant: M, principalLost: 5n });
    const f4 = await features(c4);
    expect(f4.delinquentThenClosed).toBe(false);
    expect(f4.writtenOff).toBe(true);

    // "Later" matters: a close recorded before the delinquency does not count.
    const c5 = chainAtDay40();
    c5.poolEvent(at(10), "AdvanceClosed", { advanceId: 1n, merchant: M });
    c5.poolEvent(at(20), "Delinquent", { advanceId: 1n, merchant: M });
    expect((await features(c5)).delinquentThenClosed).toBe(false);

    const c3 = chainAtDay40();
    c3.poolEvent(at(12), "WrittenOff", { advanceId: 1n, merchant: M, principalLost: 5n });
    expect((await features(c3)).writtenOff).toBe(true);
  });

  it("runs a constant number of statements for 10 and for 1,000 sales", async () => {
    const counts: number[] = [];
    for (const n of [10, 1000]) {
      const c = chainAtDay40();
      for (let i = 0; i < n; i++) c.paid(at(30) + BigInt(i % 200), M, P[i % 6]!, 20_000n);
      const r = rig({ chain: c });
      await r.indexer.syncTo();
      const before = r.store.statementCount;
      const head = r.indexer.safeHead!;
      const f = await computeFeatures(r.store, M, { time: c.time(head), block: Number(head) });
      expect(f.count30).toBe(n);
      counts.push(r.store.statementCount - before);
    }
    expect(counts).toEqual([3, 3]);
  });
});
