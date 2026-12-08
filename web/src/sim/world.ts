/**
 * The simulated world's fixed parts: who exists, the session's seeded randomness, and the error copy. Keys are
 * derived from the seed, so the same seed gives the same addresses, nonces and signatures every time.
 */
import { encodePacked, keccak256, type Address, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";

/** 1 Nov 2026 00:00 UTC: every session starts here, so 30 days of trading ends on 1 Dec. */
export const SIM_START = BigInt(Date.UTC(2026, 10, 1) / 1000);
export const DAY = 86_400;
export const UNIT = 1_000_000n;

export type ShopKey = "mama" | "bright" | "ryx";
export type LenderKey = "lender1" | "lender2";
export type ActorKey = "owner" | "agent" | "attacker" | ShopKey | LenderKey | "anyone";

export const SHOPS: Record<ShopKey, { name: string; blurb: string }> = {
  mama: { name: "Mama's Provisions", blurb: "Busy food shop, many regular buyers" },
  bright: { name: "Bright Star Gadgets", blurb: "Pays its own buyers to look busy" },
  ryx: { name: "Ryx Closet", blurb: "New fashion shop, a handful of sales" },
};
/** "Ryx Closet's", "Mama's Provisions'". */
export const possessive = (name: string) => (name.endsWith("s") ? `${name}'` : `${name}'s`);

export const SHOP_KEYS = Object.keys(SHOPS) as ShopKey[];
export const BUYERS = 12;

/** Small, fast, seeded PRNG (mulberry32). The only randomness a session uses. */
export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(n: number): number {
    return Math.floor(this.next() * n);
  }
  /** A 256-bit value, for offer nonces. */
  u256(): bigint {
    let v = 0n;
    for (let i = 0; i < 8; i++) v = (v << 32n) | BigInt(Math.floor(this.next() * 4294967296));
    return v;
  }
}

export function keyFor(seed: number, label: string): Hex {
  return keccak256(encodePacked(["string", "uint256", "string"], ["ahead-sim", BigInt(seed), label]));
}

export interface Cast {
  owner: PrivateKeyAccount;
  agent: PrivateKeyAccount;
  attacker: PrivateKeyAccount;
  shops: Record<ShopKey, { account: Address; payout: Address; altPayout: Address }>;
  lenders: Record<LenderKey, Address>;
  buyers: Address[];
  /** Addresses a shop's payout funds to fake its own sales. */
  washBuyers: Record<ShopKey, Address[]>;
}

export function castFor(seed: number): Cast {
  const acct = (l: string) => privateKeyToAccount(keyFor(seed, l));
  const addr = (l: string) => acct(l).address;
  const shops = {} as Cast["shops"];
  const washBuyers = {} as Cast["washBuyers"];
  for (const k of SHOP_KEYS) {
    shops[k] = { account: addr(`shop:${k}`), payout: addr(`payout:${k}`), altPayout: addr(`alt-payout:${k}`) };
    washBuyers[k] = Array.from({ length: 8 }, (_, i) => addr(`wash:${k}:${i}`));
  }
  return {
    owner: acct("owner"),
    agent: acct("agent"),
    attacker: acct("attacker"),
    shops,
    lenders: { lender1: addr("lender:1"), lender2: addr("lender:2") },
    buyers: Array.from({ length: BUYERS }, (_, i) => addr(`buyer:${i}`)),
    washBuyers,
  };
}

/** Plain words for every refusal the simulator can produce, keyed by the code it shows. */
export const CODE_COPY: Record<string, { reason: string; check?: string }> = {
  ok: { reason: "Done." },
  // AheadPool.acceptOffer, in the order the contract checks them.
  EnforcedPause: { reason: "The pool is paused: no new advances or deposits until the owner resumes it.", check: "1 · not paused" },
  NotMerchant: { reason: "Only the shop named in the offer can accept it.", check: "2 · caller is the shop" },
  NotRegistered: { reason: "The caller is not a registered shop.", check: "2 · registered" },
  AdvanceExists: { reason: "This shop already has an advance open.", check: "2 · no open advance" },
  MerchantWrittenOff: { reason: "This shop's last advance was written off.", check: "2 · not written off" },
  WrongSigner: { reason: "The signature is not from the pool's agent, so the offer is not real.", check: "3 · signed by the agent" },
  AgentIsRevoked: { reason: "The owner revoked the agent: nothing it signed can be accepted.", check: "3 · agent not revoked" },
  AgentExpired: { reason: "The agent's permission ran out (14 days).", check: "3 · agent not expired" },
  OfferExpired: { reason: "The offer is past its expiry time.", check: "4 · offer not expired" },
  OfferTtlTooLong: { reason: "The offer would live longer than 1 hour, which the pool never allows.", check: "4 · offer lives ≤ 1 hour" },
  NonceUsed: { reason: "This offer has already been used once.", check: "5 · nonce unused" },
  ZeroPrincipal: { reason: "An advance of zero.", check: "6 · principal > 0" },
  OverPerMerchant: { reason: "Bigger than the pool lets one shop borrow.", check: "6 · ≤ max per shop" },
  OverExposure: { reason: "Would put more of the pool out on advances than its limit.", check: "7 · ≤ max exposure" },
  OverDailyCap: { reason: "Would lend more today than the pool's daily cap.", check: "8 · ≤ daily cap" },
  FeeOutOfBounds: { reason: "The fee is outside the pool's 3–12% bounds.", check: "9 · fee in bounds" },
  HoldbackOutOfBounds: { reason: "The holdback is outside the pool's 5–25% bounds.", check: "9 · holdback in bounds" },
  TermOutOfBounds: { reason: "The term is outside the pool's 7–90 day bounds.", check: "9 · term in bounds" },
  InsufficientLiquidity: { reason: "The pool does not have that much cash idle.", check: "10 · enough idle cash" },
  // Other pool rules.
  TooEarly: { reason: "Too early: the 7-day grace (or the term) has not passed.", check: "grace / term" },
  NotBehindPace: { reason: "The shop is repaying at least half the expected pace, so it can't be flagged.", check: "behind-pace rule" },
  NotActive: { reason: "There is no active advance to flag.", check: "advance active" },
  CannotWriteOff: { reason: "Only an active or delinquent advance can be written off.", check: "advance open" },
  NoOpenBalance: { reason: "Nothing is owed.", check: "balance owed" },
  OverRepayment: { reason: "More than what is owed.", check: "≤ remaining" },
  NotCheckout: { reason: "Only the checkout can record a repayment from a sale.", check: "caller is the checkout" },
  OwnableUnauthorizedAccount: { reason: "Only the pool's owner can do this.", check: "onlyOwner" },
  InsufficientShares: { reason: "The lender does not hold that many shares.", check: "shares held" },
  ZeroShares: { reason: "Zero shares.", check: "shares > 0" },
  InvalidLimits: { reason: "The limits contradict each other.", check: "limits valid" },
  // AheadCheckout.
  AlreadyPaid: { reason: "This order was already paid; the checkout takes each order once.", check: "order unpaid" },
  // The agent service.
  offer: { reason: "The agent signed an offer." },
  decline: { reason: "The agent declined." },
  reused: { reason: "The shop already had a valid offer, so the agent returned it instead of signing another." },
  refused_agent_revoked: { reason: "The agent will not sign: the owner revoked it.", check: "agent may sign" },
  refused_agent_expired: { reason: "The agent will not sign: its permission ran out.", check: "agent may sign" },
  refused_not_registered: { reason: "The agent only underwrites registered shops.", check: "registered" },
  crafted: { reason: "An offer was put together outside the agent." },
};
