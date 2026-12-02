import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sharePrice, sharesForDeposit, sharesToWithdraw, valueOf, withdrawable, type PoolState } from "./pool.ts";

const empty: PoolState = { idleCash: 0n, outstandingPrincipal: 0n, totalShares: 0n };
// 2.50 deposited 1:1, 1.00 lent out, 0.06 of fee come back: 1.56 idle, 1.00 out, 2.56 total over 2.50 shares.
const grown: PoolState = { idleCash: 1_560_000n, outstandingPrincipal: 1_000_000n, totalShares: 2_500_000n };

describe("pool arithmetic, as AheadPool does it", () => {
  it("an empty pool takes the first deposit 1:1 at a share price of 1", () => {
    assert.equal(sharesForDeposit(empty, 500_000n), 500_000n);
    assert.equal(sharePrice(empty), 1_000_000n);
    assert.equal(valueOf(empty, 10n), 0n);
  });

  it("fee income raises the share price; values and deposits round down", () => {
    assert.equal(sharePrice(grown), 1_024_000n); // 2.56 / 2.50
    assert.equal(valueOf(grown, 1_000_000n), 1_024_000n);
    assert.equal(valueOf(grown, 1n), 1n); // 1.024 rounds down to 1
    assert.equal(sharesForDeposit(grown, 1_024_000n), 1_000_000n);
    assert.equal(sharesForDeposit(grown, 1n), 0n); // the contract reverts ZeroShares; the page refuses it first
  });

  it("only idle cash can be withdrawn", () => {
    assert.equal(withdrawable(grown, 2_500_000n), 1_560_000n); // worth 2.56, but 1.00 is out on an advance
    assert.equal(withdrawable(grown, 1_000_000n), 1_024_000n);
  });

  it("withdrawing an amount burns shares rounded up, so the lender gets at least what they asked", () => {
    const held = 1_000_000n;
    for (const ask of [1n, 3n, 333_333n, 500_000n, 1_023_999n]) {
      const shares = sharesToWithdraw(grown, held, ask)!;
      assert.ok(valueOf(grown, shares) >= ask, `ask ${ask}`);
      assert.ok(valueOf(grown, shares - 1n) < ask, `ask ${ask}: one share fewer would pay less`);
    }
    // The whole position burns exactly every share held.
    assert.equal(sharesToWithdraw(grown, held, 1_024_000n), held);
  });

  it("refuses what can't be paid: zero, more than held, more than idle", () => {
    assert.equal(sharesToWithdraw(grown, 1_000_000n, 0n), null);
    assert.equal(sharesToWithdraw(grown, 1_000_000n, 1_024_001n), null);
    assert.equal(sharesToWithdraw(grown, 2_500_000n, 1_560_001n), null);
    assert.ok(sharesToWithdraw(grown, 2_500_000n, 1_560_000n) !== null);
    assert.equal(sharesToWithdraw(empty, 0n, 1n), null);
  });
});

describe("lend errors", () => {
  it("say what happened and what to do, for every pool revert a lender can hit", async () => {
    const { lendErrorCopy } = await import("./pool.ts");
    for (const name of ["InsufficientLiquidity", "EnforcedPause", "ZeroShares", "ZeroAmount", "InsufficientShares", "NoAssetsBackingShares", "Other"]) {
      const copy = lendErrorCopy(name);
      assert.ok(copy.length > 20 && !/oops|sorry|—/i.test(copy), name);
    }
    assert.match(lendErrorCopy("EnforcedPause"), /Withdrawals still work/);
  });
});
