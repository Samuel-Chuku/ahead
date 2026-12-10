import assert from "node:assert/strict";
import { test } from "node:test";
import { amountToSend, checkRepay, maxRepay } from "./repay.ts";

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
