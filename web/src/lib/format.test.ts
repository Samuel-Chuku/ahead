import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  back, backVisible, blockNumber, bpsPercent, clock, countdown, dayMonth, exact, owed, parseUnits6, percent, shortAddress, shortHash,
  shortOrder, units, weekdayDayMonth, withUnit,
} from "./format.ts";

describe("amounts that came back or are held round down", () => {
  it("never shows more than the chain records, at every place", () => {
    assert.equal(back(8_000n, "ledger"), "0.0080");
    assert.equal(back(8_000n, "headline"), "0.00"); // 0.008 back is not 0.01 back
    assert.equal(back(404_999n, "headline"), "0.40");
    assert.equal(back(1_059_999n, "headline"), "1.05");
    assert.equal(back(99_999n, "ledger"), "0.0999");
    assert.equal(back(1n, "ledger"), "0.0000");
    assert.equal(back(1n, "exact"), "0.000001");
    assert.equal(back(0n, "headline"), "0.00");
  });

  it("a headline figure under 0.01 keeps 4 places, so something owed never reads 0.00", () => {
    assert.equal(backVisible(9_634n), "0.0096");
    assert.equal(backVisible(9_999n), "0.0099");
    assert.equal(backVisible(10_000n), "0.01");
    assert.equal(backVisible(2_514_617n), "2.51");
    assert.equal(backVisible(0n), "0.00");
  });
});

describe("amounts owed round up", () => {
  it("never shows less owed than the chain records, at every place", () => {
    assert.equal(owed(1_050_001n, "headline"), "1.06");
    assert.equal(owed(1_060_000n, "headline"), "1.06"); // exact values are not pushed up
    assert.equal(owed(1n, "headline"), "0.01");
    assert.equal(owed(1n, "ledger"), "0.0001");
    assert.equal(owed(8_000n, "ledger"), "0.0080");
    assert.equal(owed(0n, "headline"), "0.00");
  });

  it("down and up differ only when the value doesn't fit the places", () => {
    for (const raw of [0n, 10_000n, 1_060_000n, 123_450_000n]) assert.equal(units(raw, 2, "down"), units(raw, 2, "up"));
    assert.notEqual(units(1_234_567n, 2, "down"), units(1_234_567n, 2, "up"));
  });
});

describe("exact values and parsing", () => {
  it("tooltips show all 6 decimals, and large values are grouped", () => {
    assert.equal(exact(8_000n), "0.008000");
    assert.equal(exact(1_234_567_890_123n), "1,234,567.890123");
    assert.equal(withUnit(back(1_060_000n, "headline")), "1.06 tUSD8");
  });

  it("parses whole-token amounts to raw units and refuses anything else", () => {
    assert.equal(parseUnits6("0.008"), 8_000n);
    assert.equal(parseUnits6("1.06"), 1_060_000n);
    assert.equal(parseUnits6("12"), 12_000_000n);
    assert.throws(() => parseUnits6("0.0000001"));
    assert.throws(() => parseUnits6("-1"));
    assert.throws(() => units(-1n, 2, "down"));
  });
});

describe("percentages round down", () => {
  it("shows 100% only when part equals whole", () => {
    assert.equal(percent(1_060_000n, 1_060_000n), "100%");
    assert.equal(percent(1_059_999n, 1_060_000n), "99%");
    assert.equal(percent(404_000n, 1_060_000n), "38%"); // 38.11
    assert.equal(percent(90_000n, 1_060_000n), "8.4%"); // 8.49 under 10%: one decimal, down
    assert.equal(percent(106_000n, 1_060_000n), "10%");
    assert.equal(percent(0n, 1_060_000n), "0%");
    assert.equal(percent(1n, 0n), "0%");
  });

  it("basis points by the same rule", () => {
    assert.equal(bpsPercent(600), "6%");
    assert.equal(bpsPercent(850), "8.5%");
    assert.equal(bpsPercent(1000), "10%");
    assert.equal(bpsPercent(1059), "10%");
    assert.equal(bpsPercent(1250), "12%");
  });
});

describe("addresses, hashes, blocks and times", () => {
  it("one checksummed short address, whatever case comes in", () => {
    const a = "0x4b11c2d7e51a5e6b0f4b2a1fd6c7e8f9a0b137c2";
    assert.equal(shortAddress(a), shortAddress(a.toUpperCase().replace("0X", "0x")));
    assert.match(shortAddress(a), /^0x[0-9a-fA-F]{4}…[0-9a-fA-F]{4}$/);
    assert.equal(shortAddress("0xd3C0e8FC0f70531890Beb2E95A9Ef34fea85dd5E"), "0xd3C0…dd5E");
  });

  it("hashes and orders are lowercase", () => {
    assert.equal(shortHash("0x9F3A00000000000000000000000000000000000000000000000000000000C21E"), "0x9f3a…c21e");
    assert.equal(shortOrder("0x7C1E9a00"), "7c1e…");
  });

  it("block numbers are grouped and times are UTC", () => {
    assert.equal(blockNumber(4531980), "4,531,980");
    const t = Date.UTC(2026, 11, 1, 14, 2, 31) / 1000;
    assert.equal(clock(t), "14:02:31");
    assert.equal(dayMonth(t), "1 Dec");
    assert.equal(weekdayDayMonth(t), "Tue 1 Dec");
    assert.equal(countdown(42 * 60 + 10), "42:10");
    assert.equal(countdown(3725), "1:02:05");
    assert.equal(countdown(-5), "0:00");
  });
});
