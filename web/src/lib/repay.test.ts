import assert from "node:assert/strict";
import { test } from "node:test";
import { amountToSend, checkRepay, maxRepay, repayEffect, splitRepayments } from "./repay.ts";

test("a part payment and the full balance are both fine", () => {
  assert.deepEqual(checkRepay("0.6749", 684_900n, 1_528_619n), { amount: 674_900n, problem: null });
  assert.deepEqual(checkRepay("0.684900", 684_900n, 1_528_619n), { amount: 684_900n, problem: null });
});

test("more than is left, more than the wallet holds, zero and nonsense are refused", () => {
  assert.match(checkRepay("0.684901", 684_900n, 1_528_619n).problem!, /left to repay/);
  assert.match(checkRepay("0.5", 684_900n, 400_000n).problem!, /your wallet/);
  assert.match(checkRepay("0", 684_900n, 1n).problem!, /above zero/);
  assert.match(checkRepay("abc", 684_900n, 1n).problem!, /up to 6 decimals/);
  assert.deepEqual(checkRepay(" ", 684_900n, 1n), { amount: null, problem: null });
});

test("max is what's left, or the wallet if it holds less", () => {
  assert.equal(maxRepay(684_900n, 1_528_619n), 684_900n);
  assert.equal(maxRepay(684_900n, 5n), 5n);
});

test("a sale landing first: paying it all follows the balance down, a part payment never closes by surprise", () => {
  assert.equal(amountToSend(684_900n, 684_900n, 672_900n), 672_900n);
  assert.equal(amountToSend(674_900n, 684_900n, 672_900n), null);
  assert.equal(amountToSend(100_000n, 684_900n, 672_900n), 100_000n);
  assert.equal(amountToSend(684_900n, 684_900n, 0n), null);
});

test("the effect of a payment, split the way the pool splits it", () => {
  // Advance #2 on Aevum after its 0.02 sale: 0.66 principal, 0.7194 owed, 0.0375 repaid.
  const a = { principal: 660_000n, owed: 719_400n, repaid: 37_500n, principalRepaid: 34_403n, holdbackBps: 1_500 };
  const part = repayEffect(a, 671_900n);
  assert.deepEqual(part, { left: 10_000n, repaid: 709_400n, principalPart: 616_422n, feePart: 55_478n, salesLeft: 66_667n });
  // Closing returns all the principal left, so principal and fee add up exactly over the advance.
  const all = repayEffect(a, 681_900n);
  assert.equal(all.left, 0n);
  assert.equal(all.principalPart, 660_000n - 34_403n);
  assert.equal(all.salesLeft, 0n);
});

test("each repayment splits as the agent's pool ledger splits it, and the closing one returns the rest", () => {
  // The first two amounts are advance #2's real ones on Aevum: 20642 + 1858 and 11009 + 991.
  const rows = splitRepayments({
    principal: "660000",
    owed: "719400",
    repayments: [
      { amount: "22500", remaining: "696900" },
      { amount: "12000", remaining: "684900" },
      { amount: "684900", remaining: "0" },
    ],
  });
  assert.deepEqual(rows.map((r) => [r.principalPart, r.feePart]), [[20_642n, 1_858n], [11_009n, 991n], [628_349n, 56_551n]]);
});
