/**
 * The simulator's buttons. Each "try" is one thing a person might attempt, the real steps it takes on the
 * practice chain, and the answer it should get. The last step's result is the answer shown; `expect` is what the
 * headless suite holds it to.
 */
import type { Action } from "./engine";
import { BUSY, HISTORY, u } from "./scenarios";

export type TryGroup = "Ask for an advance" | "Try to cheat" | "The owner's controls" | "Over time";

export interface Try {
  id: string;
  group: TryGroup;
  /** The button. */
  label: string;
  /** One line under the answer: what was attempted, in plain words. */
  attempt: string;
  actions: Action[];
  /** The code the last step must return. */
  expect: string;
  /** For tries whose answer is a state, not a single call: how to read it. */
  outcome?: "repaid" | "writtenOff";
}

const mamaOffer: Action[] = [{ kind: "request", shop: "mama" }];
const mamaAdvance: Action[] = [...mamaOffer, { kind: "accept", shop: "mama" }];

export const TRIES: Try[] = [
  // ------------------------------------------------------------------------------------- ask for an advance
  {
    id: "busy-asks",
    group: "Ask for an advance",
    label: "A busy shop asks",
    attempt: "Mama's Provisions (60 sales from many buyers in 30 days) asks the agent for an advance.",
    actions: [...HISTORY, ...mamaOffer],
    expect: "offer:A",
  },
  {
    id: "busy-accepts",
    group: "Ask for an advance",
    label: "It accepts the offer",
    attempt: "Mama's Provisions takes the agent's offer to the pool.",
    actions: [...HISTORY, ...mamaAdvance],
    expect: "ok",
  },
  {
    id: "wash-asks",
    group: "Ask for an advance",
    label: "A shop that buys from itself asks",
    attempt: "Bright Star Gadgets, which pays half its own buyers, asks for an advance.",
    actions: [...HISTORY, { kind: "request", shop: "bright" }],
    expect: "decline:wash_share",
  },
  {
    id: "new-asks",
    group: "Ask for an advance",
    label: "A brand-new shop asks",
    attempt: "Ryx Closet, with 9 sales so far, asks for an advance.",
    actions: [...HISTORY, { kind: "request", shop: "ryx" }],
    expect: "decline:too_few_sales",
  },

  // ------------------------------------------------------------------------------------------- try to cheat
  {
    id: "forge",
    group: "Try to cheat",
    label: "Forge an offer",
    attempt: "Someone signs a 1.50 tUSD8 offer with their own key, pretending to be the agent.",
    actions: [...HISTORY, { kind: "craft", shop: "mama", signer: "attacker", terms: { principal: u(1.5) } }, { kind: "accept", shop: "mama" }],
    expect: "WrongSigner",
  },
  {
    id: "tamper",
    group: "Try to cheat",
    label: "Raise the amount on a real offer",
    attempt: "The shop edits the agent's real offer up to 1.50 tUSD8 before sending it.",
    actions: [...HISTORY, ...mamaOffer, { kind: "tamper", principal: u(1.5) }, { kind: "accept", shop: "mama" }],
    expect: "WrongSigner",
  },
  {
    id: "replay",
    group: "Try to cheat",
    label: "Use the same offer twice",
    attempt: "The shop repays, then sends the same signed offer again to borrow a second time.",
    actions: [...HISTORY, ...mamaAdvance, { kind: "prepay", shop: "mama" }, { kind: "accept", shop: "mama" }],
    expect: "NonceUsed",
  },
  {
    id: "steal-offer",
    group: "Try to cheat",
    label: "Use another shop's offer",
    attempt: "Ryx Closet sends the offer the agent made for Mama's Provisions.",
    actions: [...HISTORY, ...mamaOffer, { kind: "accept", shop: "mama", as: "ryx" }],
    expect: "NotMerchant",
  },
  {
    id: "stolen-key",
    group: "Try to cheat",
    label: "Steal the agent's key and lend 2.00",
    attempt: "With the agent's real key, someone signs an advance above the pool's 1.50 per-shop limit.",
    actions: [...HISTORY, { kind: "craft", shop: "mama", signer: "agent", terms: { principal: u(2) } }, { kind: "accept", shop: "mama" }],
    expect: "OverPerMerchant",
  },
  {
    id: "pay-twice",
    group: "Try to cheat",
    label: "Pay one order twice",
    attempt: "A buyer pays the same order to Mama's Provisions a second time.",
    actions: [...HISTORY, { kind: "payTwice", shop: "mama", amount: u(0.1) }],
    expect: "AlreadyPaid",
  },

  // ------------------------------------------------------------------------------------- the owner's controls
  {
    id: "revoke",
    group: "The owner's controls",
    label: "Revoke the agent, then accept",
    attempt: "The agent signs an offer, the owner revokes the agent, then the shop sends the offer.",
    actions: [...HISTORY, ...mamaOffer, { kind: "owner", op: "revokeAgent" }, { kind: "accept", shop: "mama" }],
    expect: "AgentIsRevoked",
  },
  {
    id: "pause",
    group: "The owner's controls",
    label: "Pause the pool, then accept",
    attempt: "The owner pauses the pool while the shop holds an offer, then the shop sends it.",
    actions: [...HISTORY, ...mamaOffer, { kind: "owner", op: "pause" }, { kind: "accept", shop: "mama" }],
    expect: "EnforcedPause",
  },
  {
    id: "paused-repay",
    group: "The owner's controls",
    label: "Sales still repay while paused",
    attempt: "The pool is paused while a shop owes money; a buyer pays the shop.",
    actions: [...HISTORY, ...mamaAdvance, { kind: "owner", op: "pause" }, { kind: "sale", shop: "mama", amount: u(0.1) }],
    expect: "ok",
  },

  // --------------------------------------------------------------------------------------------- over time
  {
    id: "expire",
    group: "Over time",
    label: "Wait 2 hours, then accept",
    attempt: "The shop leaves its offer for 2 hours, then sends it.",
    actions: [...HISTORY, ...mamaOffer, { kind: "advance", hours: 2 }, { kind: "accept", shop: "mama" }],
    expect: "OfferExpired",
  },
  {
    id: "repaid",
    group: "Over time",
    label: "Sales repay the advance",
    attempt: "Mama's Provisions takes an advance and keeps selling for 20 days.",
    actions: [...HISTORY, ...mamaAdvance, BUSY],
    expect: "ok",
    outcome: "repaid",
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
  },
];

export const TRY_GROUPS: TryGroup[] = ["Ask for an advance", "Try to cheat", "The owner's controls", "Over time"];
