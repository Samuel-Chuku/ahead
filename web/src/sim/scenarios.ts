/**
 * The scenario catalogue. Each scenario is a list of actions, the code each must produce (`expect`), and the end
 * state it must reach. The same list runs in the page and headless in the test suite.
 */
import type { Action, Snapshot } from "./engine";
import { UNIT, type ShopKey } from "./world";

export type Group = "Happy path" | "The agent says no" | "Pool limits" | "Attacks" | "Authority" | "Time" | "Long run";

export interface EndCheck {
  name: string;
  expected: string;
  actual: string;
  ok: boolean;
}

export interface Scenario {
  id: string;
  group: Group;
  title: string;
  /** One or two sentences: what this proves. */
  proves: string;
  seed: number;
  actions: Action[];
  /** Actions already run when the scenario opens (the shared month of history); the rest are stepped. */
  start?: number;
  end: (s: Snapshot) => EndCheck[];
}

export const u = (x: number) => BigInt(Math.round(x * 1_000_000));
export const A = { mama: { perDay: 2, amount: u(0.05) } } as const;
/** 30 days of trading before anything else: Mama's busy, Bright Star half self-funded, Ryx barely started. */
export const HISTORY: Action[] = [
  {
    kind: "market",
    days: 30,
    shops: { ...A, bright: { perDay: 1, amount: u(0.05), washPerDay: 1, buyers: 6 }, ryx: { perDay: 3, amount: u(0.05), every: 10 } },
    note: "A month of trading. Mama's Provisions sells every day to many buyers; Bright Star pays half its own buyers; Ryx Closet has sold on 3 days.",
  },
  { kind: "owner", op: "setAgent", expect: "ok", note: "The owner gives the agent its 14 days of signing permission." },
];
/** Ryx Closet with enough sales for Tier C. */
export const RYX_C: Action = { kind: "market", days: 6, shops: { ryx: { perDay: 2, amount: u(0.05) } }, note: "Ryx Closet sells twice a day for 6 days." };
/** Sales busy enough to repay a Tier A advance inside a few weeks. */
export const BUSY: Action = { kind: "market", days: 20, shops: { mama: { perDay: 4, amount: u(0.1) } }, note: "Mama's sells more: 4 sales a day." };

const STATUS = ["None", "Active", "Repaid", "Delinquent", "Written off"];
const status = (s: Snapshot, k: ShopKey, want: number, name = `${s.shops[k].name} advance`): EndCheck => ({
  name,
  expected: STATUS[want]!,
  actual: STATUS[s.shops[k].advance.status]!,
  ok: s.shops[k].advance.status === want,
});
const check = (name: string, expected: string, actual: string, ok: boolean): EndCheck => ({ name, expected, actual, ok });
const fmt = (raw: bigint) => (Number(raw) / Number(UNIT)).toFixed(4);
const lenderGain = (s: Snapshot): EndCheck => {
  const value = s.lenders.lender1.value + s.lenders.lender2.value;
  const shares = s.lenders.lender1.shares + s.lenders.lender2.shares;
  return check("Lenders' shares are worth more than they paid", "> 1.0000 per share", (Number(value) / Number(shares || 1n)).toFixed(4), value > shares);
};
const nothingLent = (s: Snapshot): EndCheck => check("Money out on advances", "0.0000", fmt(s.pool.outstanding), s.pool.outstanding === 0n);

export const SCENARIOS: Scenario[] = [
  // ------------------------------------------------------------------------------------------ happy path
  {
    id: "tier-a-repaid",
    group: "Happy path",
    title: "Tier A advance, repaid by sales",
    proves: "A busy shop gets an advance sized to its organic sales, and 10% of each later sale repays it in full, fee included.",
    seed: 101,
    actions: [
      ...HISTORY,
      { kind: "request", shop: "mama", expect: "offer:A", note: "Mama's asks the agent for an advance." },
      { kind: "accept", shop: "mama", expect: "ok", note: "Mama's accepts; the pool pays the principal to its payout address." },
      BUSY,
    ],
    end: (s) => [status(s, "mama", 2), nothingLent(s), lenderGain(s)],
  },
  {
    id: "tier-c-prepaid",
    group: "Happy path",
    title: "Small shop, Tier C, closes early",
    proves: "A new shop with 12 sales on 6 days reaches Tier C (smaller advance, 12% fee, 20% holdback) and can repay from its wallet at any time.",
    seed: 102,
    actions: [
      ...HISTORY,
      RYX_C,
      { kind: "request", shop: "ryx", expect: "offer:C" },
      { kind: "accept", shop: "ryx", expect: "ok" },
      { kind: "prepay", shop: "ryx", expect: "ok", note: "Ryx pays back everything it owes from its wallet." },
    ],
    end: (s) => [status(s, "ryx", 2), lenderGain(s)],
  },

  // ---------------------------------------------------------------------------------- the agent says no
  {
    id: "too-few-sales",
    group: "The agent says no",
    title: "Too few sales, then enough",
    proves: "Under 10 sales the agent declines and says why; after a week of trading the same shop qualifies.",
    seed: 201,
    actions: [
      ...HISTORY,
      { kind: "request", shop: "ryx", expect: "decline:too_few_sales" },
      RYX_C,
      { kind: "request", shop: "ryx", expect: "offer:C", note: "Same shop, a week later." },
    ],
    end: (s) => [status(s, "ryx", 0), nothingLent(s)],
  },
  {
    id: "wash-trading",
    group: "The agent says no",
    title: "Wash trading",
    proves: "Bright Star pays its own buyers. The agent traces the funding, finds half the volume is self-funded (over the 30% floor) and declines.",
    seed: 202,
    actions: [...HISTORY, { kind: "request", shop: "bright", expect: "decline:wash_share" }],
    end: (s) => [status(s, "bright", 0), nothingLent(s)],
  },
  {
    id: "advance-open",
    group: "The agent says no",
    title: "One advance at a time",
    proves: "With an advance open, the agent declines a second, and the pool refuses to accept the first offer again (AdvanceExists).",
    seed: 203,
    actions: [
      ...HISTORY,
      { kind: "request", shop: "mama", expect: "offer:A" },
      { kind: "accept", shop: "mama", expect: "ok" },
      { kind: "request", shop: "mama", expect: "decline:advance_exists" },
      { kind: "accept", shop: "mama", expect: "AdvanceExists", note: "Mama's submits the same offer again." },
    ],
    end: (s) => [status(s, "mama", 1)],
  },

  // ---------------------------------------------------------------------------------------- pool limits
  {
    id: "offer-expires",
    group: "Pool limits",
    title: "An offer lives one hour",
    proves: "An offer left for 2 hours is refused (OfferExpired); asking again gives a fresh one that works.",
    seed: 301,
    actions: [
      ...HISTORY,
      { kind: "request", shop: "mama", expect: "offer:A" },
      { kind: "advance", hours: 2 },
      { kind: "accept", shop: "mama", expect: "OfferExpired" },
      { kind: "request", shop: "mama", expect: "offer:A" },
      { kind: "accept", shop: "mama", expect: "ok" },
    ],
    end: (s) => [status(s, "mama", 1)],
  },
  {
    id: "lenders-leave",
    group: "Pool limits",
    title: "Lenders withdraw before the shop accepts",
    proves: "Lenders can always take idle cash. If that leaves too little, the old offer fails (InsufficientLiquidity) and the agent sizes the next one to what is left.",
    seed: 302,
    actions: [
      ...HISTORY,
      { kind: "request", shop: "mama", expect: "offer:A" },
      { kind: "withdraw", lender: "lender1", expect: "ok" },
      { kind: "withdraw", lender: "lender2", shares: 700_000n, expect: "ok" },
      { kind: "accept", shop: "mama", expect: "InsufficientLiquidity" },
      { kind: "request", shop: "mama", expect: "offer:A", note: "The agent now sizes the offer to the 0.30 tUSD8 still idle." },
      { kind: "accept", shop: "mama", expect: "ok" },
    ],
    end: (s) => [status(s, "mama", 1), check("Idle cash after the advance", "0.0000", fmt(s.pool.idleCash), s.pool.idleCash === 0n)],
  },
  {
    id: "exposure-full",
    group: "Pool limits",
    title: "Exposure limit reached",
    proves: "With the pool's exposure limit nearly used, the agent declines (pool_capacity), and an offer signed anyway is refused on-chain (OverExposure).",
    seed: 303,
    actions: [
      ...HISTORY,
      RYX_C,
      { kind: "setLimits", patch: { maxExposure: u(0.45) }, expect: "ok", note: "The owner lowers the exposure limit to 0.45 tUSD8." },
      { kind: "request", shop: "mama", expect: "offer:A", note: "The agent sizes Mama's offer down to the limit." },
      { kind: "accept", shop: "mama", expect: "ok" },
      { kind: "request", shop: "ryx", expect: "decline:pool_capacity" },
      { kind: "craft", shop: "ryx", signer: "agent", terms: { principal: u(0.06), feeBps: 1200, holdbackBps: 2000, termDays: 30 }, note: "Someone with the agent's key signs Ryx an offer anyway." },
      { kind: "accept", shop: "ryx", expect: "OverExposure" },
    ],
    end: (s) => [status(s, "mama", 1), status(s, "ryx", 0), check("Money out ≤ exposure limit", "≤ 0.4500", fmt(s.pool.outstanding), s.pool.outstanding <= u(0.45))],
  },
  {
    id: "daily-cap-race",
    group: "Pool limits",
    title: "Two offers, one daily cap",
    proves: "Two shops get offers at the same moment, each inside the daily cap on its own. The first acceptance uses up the cap, so the second fails (OverDailyCap); the next day a fresh offer goes through.",
    seed: 304,
    actions: [
      ...HISTORY,
      RYX_C,
      { kind: "setLimits", patch: { dailyCap: u(0.45) }, expect: "ok", note: "The owner sets the daily cap to 0.45 tUSD8, so Mama's offer alone fills it." },
      { kind: "request", shop: "mama", expect: "offer:A" },
      { kind: "request", shop: "ryx", expect: "offer:C", note: "Both offers fit the cap on their own." },
      { kind: "accept", shop: "mama", expect: "ok" },
      { kind: "accept", shop: "ryx", expect: "OverDailyCap" },
      { kind: "advance", days: 1 },
      { kind: "request", shop: "ryx", expect: "offer:C" },
      { kind: "accept", shop: "ryx", expect: "ok" },
    ],
    end: (s) => [status(s, "mama", 1), status(s, "ryx", 1)],
  },

  // -------------------------------------------------------------------------------------------- attacks
  {
    id: "forged-offer",
    group: "Attacks",
    title: "Forged and tampered offers",
    proves: "An offer signed by any key but the agent's is refused (WrongSigner), and so is a real offer with its principal raised.",
    seed: 401,
    actions: [
      ...HISTORY,
      { kind: "craft", shop: "mama", signer: "attacker", terms: { principal: u(1.5) } },
      { kind: "accept", shop: "mama", expect: "WrongSigner" },
      { kind: "request", shop: "mama", expect: "offer:A" },
      { kind: "tamper", principal: u(1.5) },
      { kind: "accept", shop: "mama", expect: "WrongSigner" },
      { kind: "accept", shop: "mama", offer: 2, expect: "ok", note: "The untouched offer still works." },
    ],
    end: (s) => [status(s, "mama", 1), check("Mama's principal", "the agent's amount, not 1.5", fmt(s.shops.mama.advance.principal), s.shops.mama.advance.principal < u(1.5))],
  },
  {
    id: "stolen-offer",
    group: "Attacks",
    title: "Someone else submits the offer",
    proves: "An offer belongs to the shop named in it: another shop or an outsider submitting it gets NotMerchant.",
    seed: 402,
    actions: [
      ...HISTORY,
      { kind: "request", shop: "mama", expect: "offer:A" },
      { kind: "accept", shop: "mama", as: "ryx", expect: "NotMerchant" },
      { kind: "accept", shop: "mama", as: "attacker", expect: "NotMerchant" },
    ],
    end: (s) => [status(s, "mama", 0), nothingLent(s)],
  },
  {
    id: "replay",
    group: "Attacks",
    title: "Replaying a used offer",
    proves: "After repaying, the shop tries the same signed offer again within its hour. Every offer has a one-time nonce, so the pool refuses (NonceUsed).",
    seed: 403,
    actions: [
      ...HISTORY,
      { kind: "request", shop: "mama", expect: "offer:A" },
      { kind: "accept", shop: "mama", expect: "ok" },
      { kind: "prepay", shop: "mama", expect: "ok" },
      { kind: "accept", shop: "mama", expect: "NonceUsed" },
    ],
    end: (s) => [status(s, "mama", 2), nothingLent(s)],
  },
  {
    id: "rogue-agent",
    group: "Attacks",
    title: "The agent's key is stolen",
    proves: "Even with the agent's real key, an attacker can't sign outside the pool's limits: every out-of-bounds offer fails its own check, and revoking the agent stops the rest.",
    seed: 404,
    actions: [
      ...HISTORY,
      { kind: "craft", shop: "mama", signer: "agent", terms: { principal: u(2) } },
      { kind: "accept", shop: "mama", expect: "OverPerMerchant" },
      { kind: "craft", shop: "mama", signer: "agent", terms: { feeBps: 2000 } },
      { kind: "accept", shop: "mama", expect: "FeeOutOfBounds" },
      { kind: "craft", shop: "mama", signer: "agent", terms: { holdbackBps: 5000 } },
      { kind: "accept", shop: "mama", expect: "HoldbackOutOfBounds" },
      { kind: "craft", shop: "mama", signer: "agent", terms: { termDays: 365 } },
      { kind: "accept", shop: "mama", expect: "TermOutOfBounds" },
      { kind: "craft", shop: "mama", signer: "agent", ttlSeconds: 7 * 86_400 },
      { kind: "accept", shop: "mama", expect: "OfferTtlTooLong" },
      { kind: "owner", op: "revokeAgent", expect: "ok", note: "The owner revokes the agent." },
      { kind: "craft", shop: "mama", signer: "agent" },
      { kind: "accept", shop: "mama", expect: "AgentIsRevoked" },
    ],
    end: (s) => [nothingLent(s), check("Agent", "revoked", s.pool.agent.revoked ? "revoked" : "active", s.pool.agent.revoked)],
  },
  {
    id: "outsider",
    group: "Attacks",
    title: "Owner-only and checkout-only calls",
    proves: "An outsider can't pause, revoke, change limits or write off (OwnableUnauthorizedAccount), can't fake a repayment (NotCheckout), and the checkout takes each order once (AlreadyPaid).",
    seed: 405,
    actions: [
      ...HISTORY,
      { kind: "owner", op: "pause", as: "attacker", expect: "OwnableUnauthorizedAccount" },
      { kind: "owner", op: "revokeAgent", as: "attacker", expect: "OwnableUnauthorizedAccount" },
      { kind: "setLimits", patch: { maxPerMerchant: u(100) }, as: "attacker", expect: "OwnableUnauthorizedAccount" },
      { kind: "request", shop: "mama", expect: "offer:A" },
      { kind: "accept", shop: "mama", expect: "ok" },
      { kind: "writeOff", shop: "mama", as: "attacker", expect: "OwnableUnauthorizedAccount" },
      { kind: "fakeRepay", shop: "mama", amount: u(0.5), expect: "NotCheckout" },
      { kind: "payTwice", shop: "mama", amount: u(0.1), expect: "AlreadyPaid" },
    ],
    end: (s) => [status(s, "mama", 1), check("Pool still running", "not paused", s.pool.paused ? "paused" : "not paused", !s.pool.paused)],
  },
  {
    id: "payout-dodge",
    group: "Attacks",
    title: "Moving the payout to dodge the holdback",
    proves: "A shop with an advance moves its payout address. The split happens in the checkout, so the next sales still repay the pool.",
    seed: 406,
    actions: [
      ...HISTORY,
      { kind: "request", shop: "mama", expect: "offer:A" },
      { kind: "accept", shop: "mama", expect: "ok" },
      { kind: "setPayout", shop: "mama", expect: "ok" },
      { kind: "market", days: 3, shops: A },
    ],
    end: (s) => [status(s, "mama", 1), check("Repaid after the move", "> 0", fmt(s.shops.mama.advance.repaid), s.shops.mama.advance.repaid > 0n)],
  },

  // ------------------------------------------------------------------------------------------ authority
  {
    id: "revoke",
    group: "Authority",
    title: "Revoking the agent",
    proves: "After a revoke, the signed offer can't be accepted (AgentIsRevoked) and the agent refuses to sign. Setting it again restores both.",
    seed: 501,
    actions: [
      ...HISTORY,
      { kind: "request", shop: "mama", expect: "offer:A" },
      { kind: "owner", op: "revokeAgent", expect: "ok" },
      { kind: "accept", shop: "mama", expect: "AgentIsRevoked" },
      { kind: "request", shop: "mama", expect: "refused_agent_revoked" },
      { kind: "owner", op: "setAgent", expect: "ok" },
      { kind: "request", shop: "mama", expect: "reused", note: "The first offer is still inside its hour, so the agent returns it." },
      { kind: "accept", shop: "mama", expect: "ok" },
    ],
    end: (s) => [status(s, "mama", 1)],
  },
  {
    id: "pause",
    group: "Authority",
    title: "Pausing the pool",
    proves: "A pause stops new advances and deposits (EnforcedPause). Repayments through sales, prepaying and withdrawing keep working.",
    seed: 502,
    actions: [
      ...HISTORY,
      { kind: "request", shop: "mama", expect: "offer:A" },
      { kind: "owner", op: "pause", expect: "ok" },
      { kind: "accept", shop: "mama", expect: "EnforcedPause" },
      { kind: "deposit", lender: "lender1", amount: u(0.5), expect: "EnforcedPause" },
      { kind: "owner", op: "unpause", expect: "ok" },
      { kind: "accept", shop: "mama", expect: "ok" },
      { kind: "owner", op: "pause", expect: "ok" },
      { kind: "sale", shop: "mama", amount: u(0.1), expect: "ok", note: "A sale while paused: the holdback still repays." },
      { kind: "prepay", shop: "mama", amount: u(0.05), expect: "ok" },
      { kind: "withdraw", lender: "lender2", shares: u(0.1), expect: "ok" },
    ],
    end: (s) => [status(s, "mama", 1), check("Pool", "paused", s.pool.paused ? "paused" : "running", s.pool.paused), check("Repaid while paused", "> 0", fmt(s.shops.mama.advance.repaid), s.shops.mama.advance.repaid > 0n)],
  },
  {
    id: "agent-expiry",
    group: "Authority",
    title: "The agent's 14 days run out",
    proves: "Fourteen days after it was set, the agent stops signing and its old offers stop working (AgentExpired) until the owner sets it again.",
    seed: 503,
    actions: [
      ...HISTORY,
      { kind: "request", shop: "mama", expect: "offer:A" },
      { kind: "advance", days: 14 },
      { kind: "request", shop: "mama", expect: "refused_agent_expired" },
      { kind: "accept", shop: "mama", expect: "AgentExpired" },
      { kind: "owner", op: "setAgent", expect: "ok" },
      { kind: "request", shop: "mama", expect: "offer:B", note: "Two weeks without sales: the 30-day window now has fewer sales, so Mama's drops to Tier B." },
      { kind: "accept", shop: "mama", expect: "ok" },
    ],
    end: (s) => [status(s, "mama", 1)],
  },

  // ----------------------------------------------------------------------------------------------- time
  {
    id: "behind-pace",
    group: "Time",
    title: "Falling behind, then written off",
    proves: "Anyone can flag a shop repaying under half the expected pace, but only after 7 days. After the term ends the owner writes it off, the holdback keeps recovering, and the agent won't lend again.",
    seed: 601,
    actions: [
      ...HISTORY,
      { kind: "request", shop: "mama", expect: "offer:A" },
      { kind: "accept", shop: "mama", expect: "ok" },
      { kind: "advance", days: 3 },
      { kind: "markDelinquent", shop: "mama", expect: "TooEarly", note: "Day 3: inside the 7-day grace." },
      { kind: "market", days: 5, shops: A },
      { kind: "markDelinquent", shop: "mama", expect: "NotBehindPace", note: "Day 8: repaying fast enough." },
      { kind: "advance", days: 10 },
      { kind: "markDelinquent", shop: "mama", expect: "ok", note: "Day 18: sales stopped, under half the pace." },
      { kind: "writeOff", shop: "mama", expect: "TooEarly", note: "The term (60 days) hasn't ended." },
      { kind: "advance", days: 45 },
      { kind: "writeOff", shop: "mama", expect: "ok" },
      { kind: "market", days: 3, shops: A, note: "Mama's sells again: the holdback still goes to the pool as recovery." },
      { kind: "owner", op: "setAgent", expect: "ok" },
      { kind: "request", shop: "mama", expect: "decline:written_off" },
    ],
    end: (s) => [status(s, "mama", 4), nothingLent(s)],
  },

  // ------------------------------------------------------------------------------------------- long run
  {
    id: "two-months",
    group: "Long run",
    title: "Two months, three shops",
    proves: "Sixty days of seeded trading: the honest busy shop borrows and repays, the wash trader never gets money, the small shop grows into Tier B, and lenders end up ahead.",
    seed: 701,
    actions: [
      ...HISTORY,
      { kind: "request", shop: "mama", expect: "offer:A" },
      { kind: "request", shop: "bright", expect: "decline:wash_share" },
      { kind: "request", shop: "ryx", expect: "decline:too_few_sales" },
      { kind: "accept", shop: "mama", expect: "ok" },
      { kind: "market", days: 14, shops: { mama: { perDay: 4, amount: u(0.1) }, bright: { perDay: 1, amount: u(0.05), washPerDay: 1, buyers: 6 }, ryx: { perDay: 2, amount: u(0.05) } } },
      { kind: "owner", op: "setAgent", expect: "ok" },
      { kind: "request", shop: "ryx", expect: "offer:B", note: "Two weeks of steady sales: Ryx Closet now reaches Tier B." },
      { kind: "accept", shop: "ryx", expect: "ok" },
      { kind: "request", shop: "bright", expect: "decline:wash_share" },
      { kind: "market", days: 16, shops: { mama: { perDay: 4, amount: u(0.1) }, bright: { perDay: 1, amount: u(0.05), washPerDay: 1, buyers: 6 }, ryx: { perDay: 2, amount: u(0.05) } } },
    ],
    end: (s) => [
      status(s, "mama", 2),
      status(s, "bright", 0),
      status(s, "ryx", 1, "Ryx Closet advance (still repaying)"),
      check("Ryx repaid so far", "> 0", fmt(s.shops.ryx.advance.repaid), s.shops.ryx.advance.repaid > 0n),
      lenderGain(s),
    ],
  },
];

/** Where a scenario opens: after the month of history unless it says otherwise. */
export const startOf = (s: Scenario) => s.start ?? 2;

export const scenarioById = (id: string) => SCENARIOS.find((s) => s.id === id);
