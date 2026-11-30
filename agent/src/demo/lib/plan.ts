import type { WalletName } from "./wallets";

/** One deployer -> wallet leg: what the wallet should hold (tUSD8 and tQDAY, decimal strings). */
export interface PlanLeg {
  to: WalletName;
  tusd8: string;
  gas: string;
}

export interface PlanSpec {
  /** Deployer legs, in funding order. Treasury's tUSD8 is whatever the buyers are still missing. */
  legs: PlanLeg[];
  /** What each of buyer-1..6 should hold, funded by treasury. */
  buyerTusd8: string;
  /** Fund only what the deployer can cover, in leg order, and report the rest as owed. */
  budgeted: boolean;
}

export type PlanName = "full" | "lean";

/** Design doc Section 18: what the deployer sends each wallet (tUSD8 and tQDAY). */
export const DEPLOYER_LEGS: PlanLeg[] = [
  { to: "lender", tusd8: "2.5", gas: "0.02" },
  { to: "treasury", tusd8: "1.8", gas: "0.05" },
  { to: "merchant-good", tusd8: "0", gas: "0.05" },
  { to: "merchant-wash", tusd8: "0.5", gas: "0.05" },
  { to: "relayer", tusd8: "0", gas: "0.5" },
];
/** Each of buyer-1..6, funded by treasury (full plan). */
export const BUYER_TUSD8 = "0.3";
/** Each of wash-buyer-1..2, funded by merchant-wash. */
export const WASH_BUYER_TUSD8 = "0.25";

export const PLANS: Record<PlanName, PlanSpec> = {
  full: { legs: DEPLOYER_LEGS, buyerTusd8: BUYER_TUSD8, budgeted: false },
  // Phase 3 brief, Chunk 0: start merchant-good's history while the faucet drips 1 tUSD8 a day.
  // Buyers first (0.15 x 6 via treasury), then merchant-wash 0.3; the lender's 2.5 waits for the full plan.
  // Gas legs are the full plan's: tQDAY is not short.
  lean: {
    legs: [
      { to: "treasury", tusd8: "0.9", gas: "0.05" },
      { to: "merchant-wash", tusd8: "0.3", gas: "0.05" },
      { to: "relayer", tusd8: "0", gas: "0.5" },
      { to: "merchant-good", tusd8: "0", gas: "0.05" },
      { to: "lender", tusd8: "0", gas: "0.02" },
    ],
    buyerTusd8: "0.15",
    budgeted: true,
  },
};

export interface Need {
  to: WalletName;
  tusd8: bigint;
  gas: bigint;
}

/**
 * Splits what is missing into what the deployer can send now and what stays owed, filling legs in order.
 * `available` undefined means no limit (fork and local mint from nothing). A leg may be part-funded.
 */
export function allocate(
  missing: Need[],
  available?: { tusd8: bigint; gas: bigint },
): { send: Need[]; owed: Need[] } {
  let tok = available?.tusd8;
  let gas = available?.gas;
  const take = (want: bigint, left: bigint | undefined): [bigint, bigint | undefined] => {
    if (left === undefined) return [want, undefined];
    const t = want < left ? want : left;
    return [t, left - t];
  };
  const send: Need[] = [];
  const owed: Need[] = [];
  for (const m of missing) {
    let t: bigint, g: bigint;
    [t, tok] = take(m.tusd8, tok);
    [g, gas] = take(m.gas, gas);
    send.push({ to: m.to, tusd8: t, gas: g });
    owed.push({ to: m.to, tusd8: m.tusd8 - t, gas: m.gas - g });
  }
  return { send, owed };
}

/**
 * Even top-up: brings every target up to the same level (at most `cap`) with what `from` has, poorest
 * first, so sales keep many distinct payers instead of draining a few. Returns the transfers to make.
 */
export function spreadEvenly(
  fromBalance: bigint,
  targets: { to: WalletName; balance: bigint }[],
  cap: bigint,
): { to: WalletName; amount: bigint }[] {
  const n = BigInt(targets.length);
  if (n === 0n || fromBalance <= 0n) return [];
  // Highest level L <= cap such that sum(max(0, L - balance)) <= fromBalance (binary search on L).
  const cost = (level: bigint) => targets.reduce((a, t) => a + (level > t.balance ? level - t.balance : 0n), 0n);
  let lo = 0n;
  let hi = cap;
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    if (cost(mid) <= fromBalance) lo = mid;
    else hi = mid - 1n;
  }
  return targets
    .filter((t) => lo > t.balance)
    .sort((a, b) => (a.balance < b.balance ? -1 : a.balance > b.balance ? 1 : 0))
    .map((t) => ({ to: t.to, amount: lo - t.balance }));
}
