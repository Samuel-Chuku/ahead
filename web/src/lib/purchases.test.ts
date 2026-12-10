import assert from "node:assert/strict";
import { test } from "node:test";
import { filterPurchases, pageOf, purchaseTotals } from "./purchases.ts";

const row = (merchant: string, amount: string, back?: string) => ({
  merchant,
  amount,
  repayment: back ? { advanceId: "1", amount: back, principalPart: back, feePart: "0" } : null,
});
const rows = [row("0xAA", "100", "15"), row("0xaa", "50"), row("0xBB", "20", "3")];

test("totals count every purchase, and the same shop once whatever its letter case", () => {
  assert.deepEqual(purchaseTotals(rows), { count: 3, repaidCount: 2, spent: 170n, toPool: 18n, shops: ["0xaa", "0xbb"] });
});

test("filters by whether it repaid an advance and by shop, keeping order", () => {
  assert.equal(filterPurchases(rows, "all", "all").length, 3);
  assert.deepEqual(filterPurchases(rows, "repaid", "all"), [rows[0], rows[2]]);
  assert.deepEqual(filterPurchases(rows, "shop", "all"), [rows[1]]);
  assert.deepEqual(filterPurchases(rows, "repaid", "0xaa"), [rows[0]]);
});

test("pages stay in range when the list shrinks or is empty", () => {
  const n = Array.from({ length: 14 }, (_, i) => i);
  assert.deepEqual(pageOf(n, 2), { rows: [10, 11, 12, 13], page: 2, pages: 3, from: 11, to: 14 });
  assert.equal(pageOf(n.slice(0, 3), 2).page, 0);
  assert.deepEqual(pageOf([], 4), { rows: [], page: 0, pages: 1, from: 0, to: 0 });
});
