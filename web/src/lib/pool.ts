/**
 * Pool arithmetic for the lend page, done the way AheadPool does it so the page never promises a figure the
 * contract won't pay. Amounts and shares are raw 6-decimal units.
 *   - deposit(assets): shares = assets × totalShares / totalAssets, rounded down (1:1 into an empty pool)
 *   - withdraw(shares): assets = shares × totalAssets / totalShares, rounded down, paid only from idle cash
 */

export interface PoolState {
  idleCash: bigint;
  outstandingPrincipal: bigint;
  totalShares: bigint;
}

export const totalAssets = (p: PoolState) => p.idleCash + p.outstandingPrincipal;

/** What `shares` are worth now, rounded down as withdraw() pays it. */
export function valueOf(p: PoolState, shares: bigint): bigint {
  if (shares === 0n || p.totalShares === 0n) return 0n;
  return (shares * totalAssets(p)) / p.totalShares;
}

/** Shares a deposit of `assets` mints, rounded down as deposit() mints them. */
export function sharesForDeposit(p: PoolState, assets: bigint): bigint {
  if (p.totalShares === 0n) return assets;
  const total = totalAssets(p);
  return total === 0n ? 0n : (assets * p.totalShares) / total;
}

/**
 * Raw tUSD8 per whole share, rounded down: 1,000,000 means one share is worth 1 tUSD8. An empty pool prices
 * the first deposit at 1:1.
 */
export function sharePrice(p: PoolState): bigint {
  if (p.totalShares === 0n) return 1_000_000n;
  return (totalAssets(p) * 1_000_000n) / p.totalShares;
}

/** The most a lender can take out right now: their shares' value, up to the pool's idle cash. */
export function withdrawable(p: PoolState, shares: bigint): bigint {
  const v = valueOf(p, shares);
  return v < p.idleCash ? v : p.idleCash;
}

/**
 * The shares to burn to receive at least `assets`: rounded up, so the lender is never paid less than they
 * asked for; all their shares when `assets` is their whole position. Null when it can't be paid: more than
 * they hold, or more than the pool has idle.
 */
export function sharesToWithdraw(p: PoolState, held: bigint, assets: bigint): bigint | null {
  if (assets <= 0n || p.totalShares === 0n) return null;
  const total = totalAssets(p);
  if (total === 0n) return null;
  const value = valueOf(p, held);
  if (assets > value) return null;
  const up = assets === value ? held : (assets * p.totalShares + total - 1n) / total;
  const shares = up > held ? held : up;
  return valueOf(p, shares) > p.idleCash ? null : shares;
}

/** A pool revert, in plain words: what happened, then what to do. */
export function lendErrorCopy(errorName: string): string {
  switch (errorName) {
    case "InsufficientLiquidity":
      return "The pool doesn't have that much idle right now: the rest is out on advances. Withdraw less, or wait for sales to repay them.";
    case "EnforcedPause":
      return "Deposits are paused by the pool owner. Withdrawals still work.";
    case "ZeroShares":
    case "ZeroAmount":
      return "That amount is too small to buy a pool share. Deposit more.";
    case "InsufficientShares":
      return "This wallet doesn't hold that many pool shares. Withdraw up to your position.";
    case "NoAssetsBackingShares":
      return "The pool has shares but nothing behind them, so it can't price a deposit. The pool owner has to resolve it.";
    default:
      return `The pool refused the transaction (${errorName}). Nothing moved.`;
  }
}
