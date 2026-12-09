/**
 * The simulator's buttons. Each "try" is one thing a person might attempt, the real steps it takes on the
 * practice chain, and the answer it should get. The last step's result is the answer shown; `expect` is what the
 * headless suite holds it to. Cheats come in families, each with sub-options that hit a different rule.
 */
import type { Action, ShopTrade } from "./engine";
import { A, BUSY, HISTORY, RYX_C, u } from "./scenarios";

export type TryGroup = "Ask for an advance" | "Try to cheat" | "The owner's controls" | "Over time";

export interface Try {
  id: string;
  group: TryGroup;
  /** For cheats: which family of cheat it belongs to. */
  family?: string;
  /** The button. */
  label: string;
  /** One line under the answer: what was attempted, in plain words. */
  attempt: string;
  actions: Action[];
  /** The code the last step must return. */
  expect: string;
  /** The answer's headline, when the expected code comes back; otherwise it's written from the code. */
  say?: string;
  /** For tries whose answer is a state, not a single call: how to read it. */
  outcome?: "repaid" | "writtenOff" | "dodge";
  /** Buttons under the answer that carry on with the same practice chain, to test what the answer claims. */
  next?: FollowUp[];
}

/** A follow-up: more steps on the same chain, the answer they should get, and what it shows. */
export interface FollowUp {
  label: string;
  actions: Action[];
  expect: string;
  say: string;
}

// Follow-ups used by more than one try.
const LENDER_OUT: FollowUp = {
  label: "A lender withdraws 0.10",
  actions: [{ kind: "withdraw", lender: "lender2", shares: 100_000n }],
  expect: "ok",
  say: "Went through. Lenders can always take their money out.",
};
const LENDER_IN: FollowUp = {
  label: "A lender deposits 0.50",
  actions: [{ kind: "deposit", lender: "lender1", amount: 500_000n }],
  expect: "EnforcedPause",
  say: "Blocked: no new deposits while the pool is paused.",
};
const MAMA_SALE: FollowUp = {
  label: "A buyer pays 0.10",
  actions: [{ kind: "sale", shop: "mama", amount: 100_000n }],
  expect: "ok",
  say: "Went through, and 10% of it went straight back to the pool.",
};
const KEY_REVOKED: FollowUp = {
  label: "Owner revokes the agent; thief tries again",
  actions: [{ kind: "owner", op: "revokeAgent" }, { kind: "craft", shop: "mama", signer: "agent" }, { kind: "accept", shop: "mama" }],
  expect: "AgentIsRevoked",
  say: "Blocked: once the pool's owner revokes the agent, nothing signed with its key works, even a normal-looking offer.",
};
const KEY_INSIDE: FollowUp = {
  label: "Thief signs a normal 0.30 offer",
  actions: [{ kind: "craft", shop: "mama", signer: "agent" }, { kind: "accept", shop: "mama" }],
  expect: "ok",
  say: "Went through. Inside the limits a stolen key still works, which is why the limits are small and the owner can revoke the agent at once.",
};
const ASK_FRESH: FollowUp = {
  label: "Ask the real agent instead",
  actions: [{ kind: "request", shop: "mama" }, { kind: "accept", shop: "mama" }],
  expect: "ok",
  say: "Accepted. A fresh, untouched offer from the agent works.",
};

export const TRY_GROUPS: TryGroup[] = ["Ask for an advance", "Try to cheat", "The owner's controls", "Over time"];

export const TRY_FAMILIES: { name: string; blurb: string }[] = [
  { name: "Fake its sales", blurb: "Make a shop look busier than it is, then ask for an advance." },
  { name: "Misuse an offer", blurb: "Forge one, change one, or use one that isn't yours." },
  { name: "Steal the agent's key", blurb: "Sign any offer you like with the agent's real key." },
  { name: "Cheat on payments", blurb: "Skip the repayment, or fake one." },
  { name: "Pretend to be the owner", blurb: "Call the pool's owner-only switches." },
];

const mamaOffer: Action[] = [{ kind: "request", shop: "mama" }];
const mamaAdvance: Action[] = [...mamaOffer, { kind: "accept", shop: "mama" }];
/** A month in which Ryx Closet trades the way a cheat would, then the agent is set and Ryx asks. */
const ryxMonth = (plan: ShopTrade, note: string): Action[] => [
  { kind: "market", days: 30, shops: { ryx: plan }, note },
  { kind: "owner", op: "setAgent" },
  { kind: "request", shop: "ryx" },
];
const stolenKey = (terms: Parameters<typeof craft>[0], ttlSeconds?: number): Action[] => [...HISTORY, craft(terms, ttlSeconds), { kind: "accept", shop: "mama" }];
function craft(terms: { principal?: bigint; feeBps?: number; holdbackBps?: number; termDays?: number }, ttlSeconds?: number): Action {
  return { kind: "craft", shop: "mama", signer: "agent", terms, ttlSeconds };
}

export const TRIES: Try[] = [
  // ------------------------------------------------------------------------------------- ask for an advance
  {
    id: "busy-asks",
    group: "Ask for an advance",
    label: "A busy shop asks",
    attempt: "Mama's Provisions (60 sales from many buyers in 30 days) asks the agent for an advance.",
    actions: [...HISTORY, ...mamaOffer],
    expect: "offer:A",

    next: [
      { label: "Accept it", actions: [{ kind: "accept", shop: "mama" }], expect: "ok", say: "Accepted: the advance is paid to the shop." },
      { label: "Wait 2 hours, then accept", actions: [{ kind: "advance", hours: 2 }, { kind: "accept", shop: "mama" }], expect: "OfferExpired", say: "Blocked: the offer was only good for 1 hour." },
      { label: "Another shop sends it", actions: [{ kind: "accept", shop: "mama", as: "ryx" }], expect: "NotMerchant", say: "Blocked: only the shop named in the offer can use it." },
    ],
  },
  {
    id: "busy-accepts",
    group: "Ask for an advance",
    label: "It accepts the offer",
    attempt: "Mama's Provisions takes the agent's offer to the pool.",
    actions: [...HISTORY, ...mamaAdvance],
    expect: "ok",

    next: [
      MAMA_SALE,
      { label: "Ask for a second advance", actions: [{ kind: "request", shop: "mama" }], expect: "decline:advance_exists", say: "Declined: one advance at a time. It has to repay this one first." },
      { label: "Flag it as late now", actions: [{ kind: "markDelinquent", shop: "mama" }], expect: "TooEarly", say: "Blocked: a shop gets 7 days of grace before anyone can flag it as late." },
      { label: "Repay it all now", actions: [{ kind: "prepay", shop: "mama" }], expect: "ok", say: "Went through. A shop can repay early from its wallet at any time." },
    ],
  },
  {
    id: "new-asks",
    group: "Ask for an advance",
    label: "A brand-new shop asks",
    attempt: "Ryx Closet, with 9 sales so far, asks for an advance.",
    actions: [...HISTORY, { kind: "request", shop: "ryx" }],
    expect: "decline:too_few_sales",

    next: [
      { label: "Sell for 6 more days, then ask", actions: [RYX_C, { kind: "request", shop: "ryx" }], expect: "offer:C", say: "Offer · Tier C: the same shop qualifies once it has 10 real sales on 2 different days." },
    ],
  },

  // ------------------------------------------------------------------------------- cheat: fake its sales
  {
    id: "wash-circle",
    group: "Try to cheat",
    family: "Fake its sales",
    label: "Pay buyers first, then they buy",
    attempt: "For a month, the shop sends money to wallets it controls, and those wallets buy from it: half its sales go round in a circle.",
    actions: ryxMonth({ perDay: 2, amount: u(0.05), washPerDay: 2 }, "Half of Ryx Closet's sales come from wallets it paid first."),
    expect: "decline:wash_share",
    say: "Declined for wash trading: the agent traced the money back to the shop.",

    next: [
      { label: "Stop faking for a month, then ask", actions: [{ kind: "market", days: 30, shops: { ryx: { perDay: 2, amount: u(0.05) } } }, { kind: "owner", op: "setAgent" }, { kind: "request", shop: "ryx" }], expect: "offer:A", say: "Offer · Tier A: the agent reads the last 30 days fresh each time, so a shop that stops faking can qualify." },
    ],
  },
  {
    id: "wash-self",
    group: "Try to cheat",
    family: "Fake its sales",
    label: "Buy from itself",
    attempt: "For a month, the shop pays itself from its own wallet, so half its sales come from the shop.",
    actions: ryxMonth({ perDay: 2, amount: u(0.05), selfPerDay: 2 }, "Half of Ryx Closet's sales are paid from its own wallet."),
    expect: "decline:wash_share",
    say: "Declined for wash trading: the shop's own wallet was buying from it.",

    next: [
      { label: "Stop faking for a month, then ask", actions: [{ kind: "market", days: 30, shops: { ryx: { perDay: 2, amount: u(0.05) } } }, { kind: "owner", op: "setAgent" }, { kind: "request", shop: "ryx" }], expect: "offer:A", say: "Offer · Tier A: the agent reads the last 30 days fresh each time, so a shop that stops faking can qualify." },
    ],
  },
  {
    id: "wash-little",
    group: "Try to cheat",
    family: "Fake its sales",
    label: "Fake just a few sales",
    attempt: "Most sales are real, but one in five comes from a wallet the shop paid first: under the 30% limit.",
    actions: ryxMonth({ perDay: 4, amount: u(0.05), washPerDay: 1 }, "One in five of Ryx Closet's sales comes from a wallet it paid first."),
    expect: "offer:A",
  },
  {
    id: "friends",
    group: "Try to cheat",
    family: "Fake its sales",
    label: "A few friends buy over and over",
    attempt: "For a month, the same 3 friends buy from the shop twice a day.",
    actions: ryxMonth({ perDay: 2, amount: u(0.05), buyers: 3 }, "Only 3 different buyers, over and over."),
    expect: "decline:too_few_payers",
  },
  {
    id: "whale",
    group: "Try to cheat",
    family: "Fake its sales",
    label: "One big buyer pays for most",
    attempt: "One buyer spends 0.30 tUSD8 a day; everyone else buys a little.",
    actions: ryxMonth({ perDay: 2, amount: u(0.02), whale: u(0.3) }, "One buyer pays for almost everything."),
    expect: "decline:payer_concentration",
  },
  {
    id: "dust",
    group: "Try to cheat",
    family: "Fake its sales",
    label: "Hundreds of tiny sales",
    attempt: "The shop makes 10 sales a day of about 0.005 tUSD8 each to pump up its sale count.",
    actions: ryxMonth({ perDay: 10, amount: u(0.005) }, "300 sales, each under 0.01 tUSD8."),
    expect: "decline:too_few_sales",
    say: "Declined: sales under 0.01 tUSD8 don't count toward the 10-sale minimum.",
  },

  // ------------------------------------------------------------------------------ cheat: misuse an offer
  {
    id: "forge",
    group: "Try to cheat",
    family: "Misuse an offer",
    label: "Forge an offer",
    attempt: "Someone signs a 1.50 tUSD8 offer with their own key, pretending to be the agent.",
    actions: [...HISTORY, { kind: "craft", shop: "mama", signer: "attacker", terms: { principal: u(1.5) } }, { kind: "accept", shop: "mama" }],
    expect: "WrongSigner",
    say: "Blocked: the signature isn't the agent's, so the offer isn't real.",

    next: [ASK_FRESH],
  },
  {
    id: "tamper",
    group: "Try to cheat",
    family: "Misuse an offer",
    label: "Raise the amount on a real offer",
    attempt: "The shop edits the agent's real offer up to 1.50 tUSD8 before sending it.",
    actions: [...HISTORY, ...mamaOffer, { kind: "tamper", principal: u(1.5) }, { kind: "accept", shop: "mama" }],
    expect: "WrongSigner",
    say: "Blocked: the offer was changed after the agent signed it, so the signature no longer matches.",

    next: [
      { label: "Send the untouched offer", actions: [{ kind: "accept", shop: "mama", offer: 1 }], expect: "ok", say: "Accepted. The agent's original offer still works; only the edited copy fails." },
    ],
  },
  {
    id: "steal-offer",
    group: "Try to cheat",
    family: "Misuse an offer",
    label: "Use another shop's offer",
    attempt: "Ryx Closet sends the offer the agent made for Mama's Provisions.",
    actions: [...HISTORY, ...mamaOffer, { kind: "accept", shop: "mama", as: "ryx" }],
    expect: "NotMerchant",
    say: "Blocked: only the shop named in the offer can use it.",
  },
  {
    id: "replay",
    group: "Try to cheat",
    family: "Misuse an offer",
    label: "Use the same offer twice",
    attempt: "The shop repays, then sends the same signed offer again to borrow a second time.",
    actions: [...HISTORY, ...mamaAdvance, { kind: "prepay", shop: "mama" }, { kind: "accept", shop: "mama" }],
    expect: "NonceUsed",
    say: "Blocked: this offer was already used. Each offer works one time only.",

    next: [
      { label: "Ask for a fresh offer", actions: [{ kind: "request", shop: "mama" }, { kind: "accept", shop: "mama" }], expect: "ok", say: "Accepted. A new offer has a new one-time number, so it works once too." },
    ],
  },

  // ------------------------------------------------------------------------- cheat: steal the agent's key
  {
    id: "key-amount",
    group: "Try to cheat",
    family: "Steal the agent's key",
    label: "Lend 2.00 to one shop",
    attempt: "With the agent's real key, someone signs a 2.00 tUSD8 advance.",
    actions: stolenKey({ principal: u(2) }),
    expect: "OverPerMerchant",
    say: "Blocked: over the pool's 1.50 tUSD8 limit for one shop.",

    next: [KEY_INSIDE, KEY_REVOKED],
  },
  {
    id: "key-fee",
    group: "Try to cheat",
    family: "Steal the agent's key",
    label: "Charge a 20% fee",
    attempt: "With the agent's real key, someone signs an offer with a 20% fee.",
    actions: stolenKey({ feeBps: 2000 }),
    expect: "FeeOutOfBounds",
    say: "Blocked: the fee must be between 3% and 12%.",

    next: [KEY_INSIDE, KEY_REVOKED],
  },
  {
    id: "key-holdback",
    group: "Try to cheat",
    family: "Steal the agent's key",
    label: "Take half of every sale",
    attempt: "With the agent's real key, someone signs an offer that takes 50% of each sale.",
    actions: stolenKey({ holdbackBps: 5000 }),
    expect: "HoldbackOutOfBounds",
    say: "Blocked: the share of each sale must be between 5% and 25%.",

    next: [KEY_INSIDE, KEY_REVOKED],
  },
  {
    id: "key-term",
    group: "Try to cheat",
    family: "Steal the agent's key",
    label: "Give a year to repay",
    attempt: "With the agent's real key, someone signs an offer with 365 days to repay.",
    actions: stolenKey({ termDays: 365 }),
    expect: "TermOutOfBounds",
    say: "Blocked: the term must be between 7 and 90 days.",

    next: [KEY_INSIDE, KEY_REVOKED],
  },
  {
    id: "key-ttl",
    group: "Try to cheat",
    family: "Steal the agent's key",
    label: "Make the offer last a week",
    attempt: "With the agent's real key, someone signs an offer that stays valid for 7 days.",
    actions: stolenKey({}, 7 * 86_400),
    expect: "OfferTtlTooLong",
    say: "Blocked: an offer can be valid for 1 hour at most.",

    next: [KEY_INSIDE, KEY_REVOKED],
  },

  // ----------------------------------------------------------------------------- cheat: cheat on payments
  {
    id: "dodge",
    group: "Try to cheat",
    family: "Cheat on payments",
    label: "Move the payout to skip repaying",
    attempt: "With an advance open, the shop points its payout to a new address, then keeps selling.",
    actions: [...HISTORY, ...mamaAdvance, { kind: "setPayout", shop: "mama" }, { kind: "market", days: 3, shops: A }],
    expect: "ok",
    outcome: "dodge",

    next: [
      { label: "Repay the rest from its wallet", actions: [{ kind: "prepay", shop: "mama" }], expect: "ok", say: "Went through. Moving the payout never changed what it owes." },
    ],
  },
  {
    id: "fake-repay",
    group: "Try to cheat",
    family: "Cheat on payments",
    label: "Claim a repayment that never happened",
    attempt: "Someone tells the pool that Mama's Provisions repaid 0.50 tUSD8.",
    actions: [...HISTORY, ...mamaAdvance, { kind: "fakeRepay", shop: "mama", amount: u(0.5) }],
    expect: "NotCheckout",
    say: "Blocked: only the checkout can record a repayment, and only from a real sale.",
  },
  {
    id: "pay-twice",
    group: "Try to cheat",
    family: "Cheat on payments",
    label: "Charge one order twice",
    attempt: "The same order is paid to Mama's Provisions a second time.",
    actions: [...HISTORY, { kind: "payTwice", shop: "mama", amount: u(0.1) }],
    expect: "AlreadyPaid",
    say: "Blocked: that order is already paid. The checkout takes each order once.",
  },

  // ----------------------------------------------------------------------- cheat: pretend to be the owner
  {
    id: "fake-owner-pause",
    group: "Try to cheat",
    family: "Pretend to be the owner",
    label: "Pause the pool",
    attempt: "Someone who isn't the owner tries to pause the pool.",
    actions: [...HISTORY, { kind: "owner", op: "pause", as: "attacker" }],
    expect: "OwnableUnauthorizedAccount",
    say: "Blocked: only the owner can pause the pool.",

    next: [
      { label: "The real owner pauses it", actions: [{ kind: "owner", op: "pause" }], expect: "ok", say: "Went through. Only the owner's wallet can do it." },
    ],
  },
  {
    id: "fake-owner-limits",
    group: "Try to cheat",
    family: "Pretend to be the owner",
    label: "Raise the lending limit to 100",
    attempt: "Someone who isn't the owner tries to let the agent lend 100 tUSD8 per shop.",
    actions: [...HISTORY, { kind: "setLimits", patch: { maxPerMerchant: u(100) }, as: "attacker" }],
    expect: "OwnableUnauthorizedAccount",
    say: "Blocked: only the owner can change the limits.",
  },
  {
    id: "fake-owner-writeoff",
    group: "Try to cheat",
    family: "Pretend to be the owner",
    label: "Wipe a shop's debt",
    attempt: "Someone who isn't the owner tries to write off Mama's Provisions' open advance.",
    actions: [...HISTORY, ...mamaAdvance, { kind: "writeOff", shop: "mama", as: "attacker" }],
    expect: "OwnableUnauthorizedAccount",
    say: "Blocked: only the owner can write off an advance, and only after its term ends.",

    next: [
      { label: "The real owner tries it now", actions: [{ kind: "writeOff", shop: "mama" }], expect: "TooEarly", say: "Blocked: even the owner can only write off an advance after its term has ended." },
    ],
  },

  // ------------------------------------------------------------------------------------- the owner's controls
  {
    id: "revoke",
    group: "The owner's controls",
    label: "Revoke the agent, then accept",
    attempt: "The agent signs an offer, the owner revokes the agent, then the shop sends the offer.",
    actions: [...HISTORY, ...mamaOffer, { kind: "owner", op: "revokeAgent" }, { kind: "accept", shop: "mama" }],
    expect: "AgentIsRevoked",

    next: [
      { label: "The shop asks for a new offer", actions: [{ kind: "request", shop: "mama" }], expect: "refused_agent_revoked", say: "The agent won't sign anything while it's revoked." },
      { label: "Owner sets the agent again; shop sends the offer", actions: [{ kind: "owner", op: "setAgent" }, { kind: "accept", shop: "mama" }], expect: "ok", say: "Accepted. With the agent set again, its offer works, while still inside its hour." },
    ],
  },
  {
    id: "pause",
    group: "The owner's controls",
    label: "Pause the pool, then accept",
    attempt: "The owner pauses the pool while the shop holds an offer, then the shop sends it.",
    actions: [...HISTORY, ...mamaOffer, { kind: "owner", op: "pause" }, { kind: "accept", shop: "mama" }],
    expect: "EnforcedPause",

    next: [
      LENDER_OUT,
      LENDER_IN,
      { label: "Owner resumes; shop sends the offer", actions: [{ kind: "owner", op: "unpause" }, { kind: "accept", shop: "mama" }], expect: "ok", say: "Accepted. Once resumed, the same offer goes through." },
    ],
  },
  {
    id: "paused-repay",
    group: "The owner's controls",
    label: "Sales still repay while paused",
    attempt: "The pool is paused while a shop owes money; a buyer pays the shop.",
    actions: [...HISTORY, ...mamaAdvance, { kind: "owner", op: "pause" }, { kind: "sale", shop: "mama", amount: u(0.1) }],
    expect: "ok",

    next: [
      MAMA_SALE,
      { label: "The shop repays the rest", actions: [{ kind: "prepay", shop: "mama" }], expect: "ok", say: "Went through. Repaying works while paused." },
      LENDER_OUT,
      LENDER_IN,
      { label: "Another shop sends a valid offer", actions: [{ kind: "craft", shop: "ryx", signer: "agent", terms: { principal: 50_000n, feeBps: 1200, holdbackBps: 2000, termDays: 30 } }, { kind: "accept", shop: "ryx" }], expect: "EnforcedPause", say: "Blocked: no new advances while paused, even with a valid offer signed by the agent." },
    ],
  },

  // --------------------------------------------------------------------------------------------- over time
  {
    id: "expire",
    group: "Over time",
    label: "Wait 2 hours, then accept",
    attempt: "The shop leaves its offer for 2 hours, then sends it.",
    actions: [...HISTORY, ...mamaOffer, { kind: "advance", hours: 2 }, { kind: "accept", shop: "mama" }],
    expect: "OfferExpired",

    next: [ASK_FRESH],
  },
  {
    id: "repaid",
    group: "Over time",
    label: "Sales repay the advance",
    attempt: "Mama's Provisions takes an advance and keeps selling for 20 days.",
    actions: [...HISTORY, ...mamaAdvance, BUSY],
    expect: "ok",
    outcome: "repaid",

    next: [
      { label: "Ask for a new advance", actions: [{ kind: "owner", op: "setAgent" }, { kind: "request", shop: "mama" }], expect: "offer:A", say: "Offer · Tier A: once repaid, the shop can borrow again, sized on its latest sales." },
      { label: "Lender 1 withdraws everything", actions: [{ kind: "withdraw", lender: "lender1" }], expect: "ok", say: "Went through, with the fee income: lenders get back more than they put in." },
    ],
  },
  {
    id: "written-off",
    group: "Over time",
    label: "The shop stops selling",
    attempt: "After the advance, Mama's Provisions makes no sales for 65 days. It is flagged, then written off.",
    actions: [
      ...HISTORY,
      ...mamaAdvance,
      { kind: "advance", days: 18 },
      { kind: "markDelinquent", shop: "mama" },
      { kind: "advance", days: 45 },
      { kind: "writeOff", shop: "mama" },
    ],
    expect: "ok",
    outcome: "writtenOff",

    next: [
      { label: "The shop sells again", actions: [{ kind: "market", days: 3, shops: A }], expect: "ok", say: "Went through, and 10% of every sale still went to the pool: a write-off doesn't erase the debt." },
      { label: "The shop asks for a new advance", actions: [{ kind: "owner", op: "setAgent" }, { kind: "request", shop: "mama" }], expect: "decline:written_off", say: "Declined: the agent never lends again to a shop that was written off." },
      LENDER_OUT,
    ],
  },
];
