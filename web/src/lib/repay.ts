import { owed, back, parseUnits6, withUnit } from "./format.ts";

export interface RepayCheck {
  /** Raw units, or null while there's no valid amount. */
  amount: bigint | null;
  /** What's wrong with it, in plain words. */
  problem: string | null;
}

/** A typed early repayment against what the advance still owes and what the shop's wallet holds. */
export function checkRepay(text: string, remaining: bigint, balance: bigint): RepayCheck {
  if (text.trim() === "") return { amount: null, problem: null };
  let amount: bigint;
  try {
    amount = parseUnits6(text);
  } catch {
    return { amount: null, problem: "Enter an amount in tUSD8, up to 6 decimals." };
  }
  if (amount <= 0n) return { amount: null, problem: "Enter an amount above zero." };
  if (amount > remaining) return { amount, problem: `More than the ${withUnit(owed(remaining, "ledger"))} left to repay.` };
  if (amount > balance) return { amount, problem: `Above your wallet's ${withUnit(back(balance, "ledger"))}.` };
  return { amount, problem: null };
}

/** The most that can be repaid now: what's left, or the whole wallet if that's less. */
export const maxRepay = (remaining: bigint, balance: bigint) => (balance < remaining ? balance : remaining);

/**
 * What to send once the balance left has been read again: a sale can repay part of the advance between typing and
 * sending, and the pool refuses more than is left. Paying it all off follows the new balance down; a part payment
 * that no longer fits returns null, so the shop decides again.
 */
export function amountToSend(amount: bigint, remainingThen: bigint, remainingNow: bigint): bigint | null {
  if (remainingNow === 0n) return null;
  if (amount <= remainingNow) return amount;
  return amount === remainingThen ? remainingNow : null;
}

/** The advance's figures as the pool holds them (AheadPool.activeAdvance). */
export interface RepayState {
  principal: bigint;
  owed: bigint;
  repaid: bigint;
  principalRepaid: bigint;
  holdbackBps: number;
}

/**
 * What repaying `amount` (no more than is left) would do. The split into principal and fee is the pool's own:
 * pro rata, rounded down, until the payment that closes the advance, which returns whatever principal is left.
 */
export function repayEffect(a: RepayState, amount: bigint) {
  const left = a.owed - a.repaid - amount;
  const principalPart = left === 0n ? a.principal - a.principalRepaid : (amount * a.principal) / a.owed;
  const h = BigInt(a.holdbackBps);
  return {
    left,
    repaid: a.repaid + amount,
    principalPart,
    feePart: amount - principalPart,
    /** Sales it would still take to repay the rest, rounded up. */
    salesLeft: h === 0n ? null : (left * 10_000n + h - 1n) / h,
  };
}

/** Each repayment of an advance (oldest first) with its principal and fee parts, split as the pool splits them. */
export function splitRepayments<T extends { amount: string; remaining: string }>(a: { principal: string; owed: string; repayments: T[] }) {
  const principal = BigInt(a.principal);
  let returned = 0n;
  return a.repayments.map((r) => {
    const amount = BigInt(r.amount);
    const principalPart = BigInt(r.remaining) === 0n ? principal - returned : (amount * principal) / BigInt(a.owed);
    returned += principalPart;
    return { ...r, principalPart, feePart: amount - principalPart };
  });
}

/** A refused early repayment, in plain words. */
export function repayErrorCopy(errorName: string): string {
  switch (errorName) {
    case "OverRepayment":
      return "A sale repaid part of this advance first, so that's now more than is left. Check the amount and try again.";
    case "NoOpenBalance":
      return "This advance is already repaid.";
    default:
      return `The pool refused the repayment (${errorName}). Nothing moved.`;
  }
}
