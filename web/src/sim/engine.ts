/**
 * The simulator engine. A session is a seed, a scenario and a list of actions; its state is what you get by
 * running those actions, in order, on a fresh in-page chain with Ahead's real contracts and the agent's real
 * underwriting code. Same seed + same actions = the same event log, byte for byte.
 *
 * Real here: AheadPool and AheadCheckout bytecode, and from the agent: decide(), the feature fold, the EIP-712
 * offer and its signing, the signer-status rule and the template rationale. Simulated: the token (MockUSD8), the
 * clock, buyers, keys, and the agent service's orchestration (offer reuse and refusals, mirrored from
 * agent/src/underwriter/service.ts).
 */
import { aheadCheckoutAbi, aheadPoolAbi } from "@aevum-kit/aevum";
import { formatUnits, maxUint256, toHex, type Abi, type Address, type Hex } from "viem";
import { agentStatusOf, canSign } from "../../../agent/src/underwriter/agentStatus";
import { foldFeatures, type Features } from "../../../agent/src/underwriter/featureFold";
import { OFFER_TTL_S, offerHash, signOffer } from "../../../agent/src/underwriter/offers";
import { decide, type Decision, type PoolState } from "../../../agent/src/underwriter/policy";
import { templateRationale } from "../../../agent/src/underwriter/rationale";
import { aheadCheckoutBytecode, aheadPoolBytecode, mockUSD8Bytecode, mockUsd8Abi } from "./bytecode";
import { SimChain, SIM_CHAIN_ID, type CallResult, type SimLog } from "./chain";
import {
  castFor,
  CODE_COPY,
  possessive,
  DAY,
  Rng,
  SHOP_KEYS,
  SHOPS,
  SIM_START,
  UNIT,
  type ActorKey,
  type Cast,
  type LenderKey,
  type ShopKey,
} from "./world";

export const ENGINE_VERSION = "ahead-sim/1";
const POOL = aheadPoolAbi as Abi;
const CHECKOUT = aheadCheckoutAbi as Abi;
const TOKEN = mockUsd8Abi as Abi;

// ------------------------------------------------------------------------------------------------- actions

export interface OfferTerms {
  principal: bigint;
  feeBps: number;
  holdbackBps: number;
  termDays: number;
}

/** Every way the world can change. `expect` is the code the scenario says this action must produce. */
export type Action = (
  | { kind: "advance"; days?: number; hours?: number }
  | { kind: "market"; days: number; shops: Partial<Record<ShopKey, ShopTrade>> }
  | { kind: "sale"; shop: ShopKey; amount: bigint; orderId?: string }
  | { kind: "request"; shop: ShopKey }
  | { kind: "accept"; shop: ShopKey; offer?: number; as?: ActorKey }
  | { kind: "craft"; shop: ShopKey; signer: "agent" | "attacker"; terms?: Partial<OfferTerms>; ttlSeconds?: number; from?: number }
  | { kind: "tamper"; offer?: number; principal: bigint }
  | { kind: "prepay"; shop: ShopKey; amount?: bigint }
  | { kind: "deposit"; lender: LenderKey; amount: bigint }
  | { kind: "withdraw"; lender: LenderKey; shares?: bigint }
  | { kind: "owner"; op: "revokeAgent" | "setAgent" | "pause" | "unpause"; as?: ActorKey }
  | { kind: "setLimits"; patch: Partial<Limits>; as?: ActorKey }
  | { kind: "writeOff"; shop: ShopKey; as?: ActorKey }
  | { kind: "markDelinquent"; shop: ShopKey }
  | { kind: "setPayout"; shop: ShopKey }
  | { kind: "fakeRepay"; shop: ShopKey; amount: bigint }
  | { kind: "payTwice"; shop: ShopKey; amount: bigint }
) & { expect?: string; note?: string };

/** How one shop trades each day of a `market` action. */
export interface ShopTrade {
  /** Sales per active day, from real (unfunded) buyers. */
  perDay: number;
  /** Typical basket; each sale is ±20% around it. */
  amount: bigint;
  /** How many distinct buyers it draws from (default all 12). */
  buyers?: number;
  /** Sells only on every Nth day (default every day). */
  every?: number;
  /** Extra sales per day paid by buyers the shop funded itself. */
  washPerDay?: number;
  /** Sales per day the shop pays to itself, from its own wallet. */
  selfPerDay?: number;
  /** One big buyer (buyer 0) pays this much every active day. */
  whale?: bigint;
}

export interface Limits {
  maxPerMerchant: bigint;
  maxExposure: bigint;
  dailyCap: bigint;
  minFeeBps: number;
  maxFeeBps: number;
  minHoldbackBps: number;
  maxHoldbackBps: number;
  minTermDays: number;
  maxTermDays: number;
  agentTtl: bigint;
}

// -------------------------------------------------------------------------------------------------- events

export type Layer = "contract" | "agent" | "world";

export interface SimEvent {
  seq: number;
  /** Simulated unix time. */
  at: number;
  /** Index of the action that produced it; -1 for setup. */
  action: number;
  actor: string;
  title: string;
  detail?: string;
  /** Which layer decided the outcome: the contracts, the agent's code, or the simulated world. */
  layer: Layer;
  result: { ok: boolean; code: string; reason: string; check?: string };
  /** For an offer the agent or an attacker produced. */
  offerId?: number;
  expected?: { code: string; met: boolean };
}

export interface SimOffer {
  id: number;
  shop: ShopKey;
  signer: "agent" | "attacker";
  merchant: Address;
  principal: bigint;
  feeBps: number;
  holdbackBps: number;
  termDays: number;
  nonce: bigint;
  expiresAt: bigint;
  signature: Hex;
  /** The agent's decision behind it, when the agent signed it through the normal path. */
  decision?: Decision;
  tampered?: boolean;
}

export interface DecisionRecord {
  shop: ShopKey;
  at: number;
  decision: Decision;
  features: Features;
  rationale: string;
  offerId?: number;
}

export interface Violation {
  seq: number;
  invariant: string;
  detail: string;
}

/** Status ladder of an advance, as the pool stores it. */
export const STATUS = ["None", "Active", "Repaid", "Delinquent", "WrittenOff"] as const;
const ALLOWED_STEPS = new Set(["0>1", "2>1", "1>2", "1>3", "3>2", "1>4", "3>4"]);

// ------------------------------------------------------------------------------------------------ snapshot

export interface AdvanceView {
  id: bigint;
  principal: bigint;
  fee: bigint;
  owed: bigint;
  repaid: bigint;
  principalRepaid: bigint;
  holdbackBps: number;
  startedAt: bigint;
  termEnd: bigint;
  status: number;
}

export interface Snapshot {
  time: number;
  pool: {
    idleCash: bigint;
    outstanding: bigint;
    totalAssets: bigint;
    totalShares: bigint;
    poolBalance: bigint;
    paused: boolean;
    dailyToday: bigint;
    limits: Limits;
    agent: { address: Address; expiry: number; revoked: boolean; status: string };
  };
  shops: Record<ShopKey, { name: string; account: Address; payout: Address; advance: AdvanceView; remaining: bigint; payoutBalance: bigint; sales: number; volume: bigint }>;
  lenders: Record<LenderKey, { shares: bigint; value: bigint; wallet: bigint }>;
  counters: Counters;
}

export interface Counters {
  sales: number;
  holdbackRepaid: bigint;
  offersSigned: number;
  declines: number;
  refusals: number;
  accepted: number;
  rejectedByChain: number;
  attacksBlocked: number;
}

/** The invariants, in the order the UI lists them. */
export const INVARIANTS = [
  { id: "conservation", label: "Every tUSD8 is accounted for", detail: "Balances of every address sum to the token's total supply, and each address's postings match its balance." },
  { id: "books", label: "Pool books balance", detail: "Total assets = idle cash + money out on advances, and the pool holds at least its idle cash." },
  { id: "outstanding", label: "Money out matches the advances", detail: "Outstanding principal = sum of unrepaid principal over active and delinquent advances." },
  { id: "overRepay", label: "Never repaid more than owed", detail: "For every advance, repaid ≤ owed." },
  { id: "limits", label: "Limits held at every acceptance", detail: "Each advance ≤ max per shop; total out ≤ max exposure; each day's lending ≤ daily cap." },
  { id: "nonce", label: "Each offer used at most once", detail: "No nonce appears in two accepted offers." },
  { id: "authority", label: "No advance without authority", detail: "Nothing accepted while the agent is revoked or expired, or while the pool is paused." },
  { id: "split", label: "Holdback split exact", detail: "Each sale sends min(amount × holdback, still owed) to the pool and the rest to the shop." },
  { id: "agentBounds", label: "The agent stays inside the limits", detail: "Every offer the agent signs passes the pool's limits at the moment it signs." },
  { id: "ladder", label: "Advance status only moves forward", detail: "Active → Repaid, Active → Delinquent → Repaid / Written off, Active → Written off." },
] as const;
export type InvariantId = (typeof INVARIANTS)[number]["id"];

// ------------------------------------------------------------------------------------------------- session

export interface SessionData {
  scenarioId: string;
  seed: number;
  actions: Action[];
}

export class SimSession {
  readonly events: SimEvent[] = [];
  readonly offers: SimOffer[] = [];
  readonly decisions: DecisionRecord[] = [];
  readonly violations: Violation[] = [];
  /** Postings derived from every Transfer log: the double-entry view of the token. */
  readonly postings = new Map<string, bigint>();
  readonly counters: Counters = { sales: 0, holdbackRepaid: 0n, offersSigned: 0, declines: 0, refusals: 0, accepted: 0, rejectedByChain: 0, attacksBlocked: 0 };
  /** Actions run so far. */
  ran = 0;
  halted = false;

  private readonly rng: Rng;
  private readonly cast: Cast;
  private token!: Address;
  private pool!: Address;
  private checkout!: Address;
  private orderSeq = 0;
  private readonly salesIndex: { shop: ShopKey; payer: string; amount: bigint; blockTime: number }[] = [];
  private readonly fundIndex: { from: string; to: string; blockTime: number }[] = [];
  private readonly acceptedNonces = new Set<bigint>();
  private readonly lastStatus: Record<ShopKey, number> = { mama: 0, bright: 0, ryx: 0 };
  private readonly history: Record<ShopKey, { delinquentAdvance?: bigint; delinquentThenClosed: boolean; writtenOff: boolean }> = {
    mama: { delinquentThenClosed: false, writtenOff: false },
    bright: { delinquentThenClosed: false, writtenOff: false },
    ryx: { delinquentThenClosed: false, writtenOff: false },
  };
  private readonly invariantFirstFail = new Map<InvariantId, number>();

  private constructor(
    readonly data: SessionData,
    readonly chain: SimChain,
  ) {
    this.rng = new Rng(data.seed);
    this.cast = castFor(data.seed);
  }

  get id(): string {
    return `sim_${this.data.scenarioId}_${this.data.seed}`;
  }
  get now(): number {
    return Number(this.chain.time);
  }
  get addresses() {
    return { token: this.token, pool: this.pool, checkout: this.checkout, cast: this.cast };
  }

  /** Creates the world (contracts, lenders, shops, buyers) and runs the first `upTo` actions. */
  static async start(data: SessionData, upTo = 0): Promise<SimSession> {
    // Own copy of the actions: act() inserts into it, and the caller's list must stay as it was.
    const s = new SimSession({ ...data, actions: [...data.actions] }, await SimChain.create(SIM_START));
    await s.setup();
    await s.runTo(upTo);
    return s;
  }

  /**
   * A follow-up: rebuilds the chain `base` ran to the end (same seed, same steps, so the same chain) and runs
   * `extra` on top. Every follow-up starts from the answer itself, whatever was pressed before it.
   */
  static async branch(base: SessionData, extra: Action[]): Promise<SimSession> {
    const s = await SimSession.start(base, Infinity);
    for (const a of extra) await s.act(a);
    return s;
  }

  async runTo(n: number): Promise<void> {
    while (this.ran < Math.min(n, this.data.actions.length) && !this.halted) await this.step();
  }

  /** Runs the next action. */
  async step(): Promise<void> {
    if (this.halted || this.ran >= this.data.actions.length) return;
    const i = this.ran;
    const a = this.data.actions[i]!;
    const before = this.events.length;
    await this.apply(a, i);
    this.ran++;
    // The action's headline event is its last one; grade it against the scenario's expectation.
    if (a.expect !== undefined && this.events.length > before) {
      const ev = this.events[this.events.length - 1]!;
      ev.expected = { code: a.expect, met: ev.result.code === a.expect };
    }
    await this.checkInvariants();
  }

  /** Appends an action (from the control dock) and runs it. */
  async act(a: Action): Promise<void> {
    this.data.actions.splice(this.ran, 0, a);
    await this.step();
  }

  // ----------------------------------------------------------------------------------------------- setup

  private async setup(): Promise<void> {
    const c = this.cast;
    const owner = c.owner.address;
    this.token = await this.chain.deploy(owner, TOKEN, mockUSD8Bytecode, []);
    this.pool = await this.chain.deploy(owner, POOL, aheadPoolBytecode, [this.token, owner]);
    this.checkout = await this.chain.deploy(owner, CHECKOUT, aheadCheckoutBytecode, [this.pool]);
    await this.must(owner, this.pool, POOL, "setCheckout", [this.checkout]);
    this.log({ action: -1, actor: "Owner", title: "Deployed AheadPool and AheadCheckout with the live limits", layer: "contract", code: "ok" });

    for (const [l, amt] of [["lender1", 1_500_000n], ["lender2", 1_000_000n]] as const) {
      await this.must(c.lenders[l], this.token, TOKEN, "mint", [c.lenders[l], amt * 2n]);
      await this.must(c.lenders[l], this.token, TOKEN, "approve", [this.pool, maxUint256]);
      await this.must(c.lenders[l], this.pool, POOL, "deposit", [amt]);
    }
    this.log({ action: -1, actor: "Lenders", title: "Two lenders deposited 2.5 tUSD8", layer: "contract", code: "ok" });

    for (const b of c.buyers) {
      await this.must(b, this.token, TOKEN, "mint", [b, 1_000n * UNIT]);
      await this.must(b, this.token, TOKEN, "approve", [this.checkout, maxUint256]);
    }
    for (const k of SHOP_KEYS) {
      const sh = c.shops[k];
      await this.must(sh.account, this.checkout, CHECKOUT, "registerMerchant", [sh.payout]);
      await this.must(sh.account, this.token, TOKEN, "approve", [this.pool, maxUint256]);
      await this.must(sh.account, this.token, TOKEN, "approve", [this.checkout, maxUint256]);
      for (const w of c.washBuyers[k]) await this.must(w, this.token, TOKEN, "approve", [this.checkout, maxUint256]);
    }
    this.log({ action: -1, actor: "Shops", title: "Three shops registered on the checkout; 12 buyers funded", layer: "contract", code: "ok" });
    for (const k of SHOP_KEYS) this.lastStatus[k] = 0;
  }

  // --------------------------------------------------------------------------------------------- actions

  private async apply(a: Action, i: number): Promise<void> {
    const c = this.cast;
    switch (a.kind) {
      case "advance": {
        const secs = (a.days ?? 0) * DAY + (a.hours ?? 0) * 3600;
        this.chain.time += BigInt(secs);
        return this.log({ action: i, actor: "Clock", title: `Time moves ${describeSpan(secs)}`, layer: "world", code: "ok" });
      }
      case "market": {
        const tally = new Map<ShopKey, { n: number; vol: number; wash: number; held: bigint }>();
        for (let d = 0; d < a.days; d++) {
          for (const k of SHOP_KEYS) {
            const plan = a.shops[k];
            if (!plan || d % (plan.every ?? 1) !== 0) continue;
            const t = tally.get(k) ?? { n: 0, vol: 0, wash: 0, held: 0n };
            const pool = Math.min(plan.buyers ?? c.buyers.length, c.buyers.length);
            for (let j = 0; j < plan.perDay; j++) {
              // ±20% around the typical basket, in whole 0.001 tUSD8.
              const amount = ((plan.amount * BigInt(80 + this.rng.int(41))) / 100n / 1000n) * 1000n;
              const r = await this.sale(k, c.buyers[this.rng.int(pool)]!, amount);
              if (r.ok) {
                t.n++;
                t.vol += Number(amount);
                t.held += r.holdback;
              }
            }
            for (let j = 0; j < (plan.washPerDay ?? 0); j++) {
              // The shop's own payout funds a "buyer", who then pays the shop: the money goes round in a circle.
              const sh = c.shops[k];
              const w = c.washBuyers[k][this.rng.int(c.washBuyers[k].length)]!;
              await this.must(sh.payout, this.token, TOKEN, "mint", [sh.payout, plan.amount]);
              await this.must(sh.payout, this.token, TOKEN, "transfer", [w, plan.amount]);
              const r = await this.sale(k, w, plan.amount);
              if (r.ok) {
                t.n++;
                t.wash++;
                t.vol += Number(plan.amount);
                t.held += r.holdback;
              }
            }
            for (let j = 0; j < (plan.selfPerDay ?? 0); j++) {
              // The shop buys from itself with its own wallet.
              const sh = c.shops[k];
              await this.must(sh.account, this.token, TOKEN, "mint", [sh.account, plan.amount]);
              const r = await this.sale(k, sh.account, plan.amount);
              if (r.ok) {
                t.n++;
                t.wash++;
                t.vol += Number(plan.amount);
                t.held += r.holdback;
              }
            }
            if (plan.whale) {
              const r = await this.sale(k, c.buyers[0]!, plan.whale);
              if (r.ok) {
                t.n++;
                t.vol += Number(plan.whale);
                t.held += r.holdback;
              }
            }
            tally.set(k, t);
          }
          this.chain.time += BigInt(DAY);
        }
        const parts = [...tally].map(([k, t]) => `${SHOPS[k].name} ${t.n}${t.wash ? ` (${t.wash} self-funded)` : ""}`);
        const held = [...tally.values()].reduce((x, t) => x + t.held, 0n);
        return this.log({
          action: i,
          actor: "Market",
          title: `${a.days} day${a.days === 1 ? "" : "s"} of trading · ${parts.join(" · ")} sales`,
          detail: held > 0n ? `${tusd(held)} tUSD8 of it went to the pool as holdback.` : "No advance was open, so every sale went to the shops in full.",
          layer: "world",
          code: "ok",
        });
      }
      case "sale": {
        const r = await this.sale(a.shop, c.buyers[this.rng.int(c.buyers.length)]!, a.amount, a.orderId);
        return this.logCall(i, "Buyer", `Pays ${SHOPS[a.shop].name} ${tusd(a.amount)} tUSD8`, r.result, r.ok && r.holdback > 0n ? `${tusd(r.holdback)} tUSD8 held back to the pool.` : undefined);
      }
      case "payTwice": {
        const orderId = `order-${++this.orderSeq}`;
        const buyer = c.buyers[0]!;
        await this.sale(a.shop, buyer, a.amount, orderId);
        const r = await this.sale(a.shop, buyer, a.amount, orderId);
        this.counters.attacksBlocked += r.ok ? 0 : 1;
        return this.logCall(i, "Buyer", `Pays the same order to ${SHOPS[a.shop].name} a second time`, r.result);
      }
      case "request":
        return this.request(a.shop, i);
      case "craft":
        return this.craft(a, i);
      case "tamper": {
        const src = this.pickOffer(a.offer);
        if (!src) return this.log({ action: i, actor: "Attacker", title: "No offer to tamper with", layer: "world", code: "ok" });
        const o: SimOffer = { ...src, id: this.offers.length + 1, principal: a.principal, tampered: true, decision: undefined };
        this.offers.push(o);
        return this.log({
          action: i,
          actor: "Attacker",
          title: `Copies offer #${src.id} and raises the principal to ${tusd(a.principal)} tUSD8`,
          detail: "The signature is left as the agent made it.",
          layer: "world",
          code: "crafted",
          offerId: o.id,
        });
      }
      case "accept":
        return this.accept(a, i);
      case "prepay": {
        const sh = c.shops[a.shop];
        const owed = await this.chain.read<bigint>(this.pool, POOL, "remaining", [sh.account]);
        const amount = a.amount ?? owed;
        if (amount > 0n) await this.must(sh.account, this.token, TOKEN, "mint", [sh.account, amount]);
        const r = await this.send(sh.account, this.pool, POOL, "prepay", [amount]);
        return this.logCall(i, SHOPS[a.shop].name, `Prepays ${tusd(amount)} tUSD8 from its wallet`, r);
      }
      case "deposit": {
        const who = c.lenders[a.lender];
        await this.must(who, this.token, TOKEN, "mint", [who, a.amount]);
        const r = await this.send(who, this.pool, POOL, "deposit", [a.amount]);
        return this.logCall(i, lenderName(a.lender), `Deposits ${tusd(a.amount)} tUSD8`, r);
      }
      case "withdraw": {
        const who = c.lenders[a.lender];
        const shares = a.shares ?? (await this.chain.read<bigint>(this.pool, POOL, "sharesOf", [who]));
        const r = await this.send(who, this.pool, POOL, "withdraw", [shares]);
        return this.logCall(i, lenderName(a.lender), `Withdraws ${tusd(shares)} shares`, r);
      }
      case "owner": {
        const from = this.actorAddress(a.as ?? "owner");
        const args = a.op === "setAgent" ? [c.agent.address] : [];
        const r = await this.send(from, this.pool, POOL, a.op, args);
        if (!r.ok && a.as && a.as !== "owner") this.counters.attacksBlocked++;
        const words = { revokeAgent: "Revokes the agent", setAgent: "Sets the agent again for 14 days", pause: "Pauses the pool", unpause: "Resumes the pool" }[a.op];
        return this.logCall(i, actorName(a.as ?? "owner"), words, r);
      }
      case "setLimits": {
        const cur = await this.limits();
        const next = { ...cur, ...a.patch };
        const r = await this.send(this.actorAddress(a.as ?? "owner"), this.pool, POOL, "setLimits", [next]);
        if (!r.ok && a.as && a.as !== "owner") this.counters.attacksBlocked++;
        const what = Object.entries(a.patch)
          .map(([k, v]) => `${k} ${typeof v === "bigint" && k !== "agentTtl" ? tusd(v) : String(v)}`)
          .join(", ");
        return this.logCall(i, actorName(a.as ?? "owner"), `Sets limits: ${what}`, r);
      }
      case "writeOff": {
        const r = await this.send(this.actorAddress(a.as ?? "owner"), this.pool, POOL, "writeOff", [c.shops[a.shop].account]);
        if (!r.ok && a.as && a.as !== "owner") this.counters.attacksBlocked++;
        return this.logCall(i, actorName(a.as ?? "owner"), `Writes off ${possessive(SHOPS[a.shop].name)} advance`, r);
      }
      case "markDelinquent": {
        const r = await this.send(c.attacker.address, this.pool, POOL, "markDelinquent", [c.shops[a.shop].account]);
        return this.logCall(i, "Anyone", `Flags ${SHOPS[a.shop].name} as behind on repayments`, r);
      }
      case "setPayout": {
        const sh = c.shops[a.shop];
        const r = await this.send(sh.account, this.checkout, CHECKOUT, "setPayout", [sh.altPayout]);
        return this.logCall(i, SHOPS[a.shop].name, "Moves its payout to a new address", r, "The split happens inside the checkout, so the holdback still applies.");
      }
      case "fakeRepay": {
        const r = await this.send(c.attacker.address, this.pool, POOL, "recordRepayment", [c.shops[a.shop].account, a.amount]);
        if (!r.ok) this.counters.attacksBlocked++;
        return this.logCall(i, "Attacker", `Tells the pool ${SHOPS[a.shop].name} repaid ${tusd(a.amount)} tUSD8`, r);
      }
    }
  }

  /** One sale through the real checkout, checking the holdback split (invariant 8) against the pool's view before it. */
  private async sale(shop: ShopKey, buyer: Address, amount: bigint, orderIdIn?: string): Promise<{ ok: boolean; holdback: bigint; result: CallResult }> {
    const sh = this.cast.shops[shop];
    const orderId = toHex(orderIdIn ?? `order-${++this.orderSeq}`, { size: 32 });
    const bps = BigInt(await this.chain.read<number>(this.pool, POOL, "holdbackBps", [sh.account]));
    const remaining = await this.chain.read<bigint>(this.pool, POOL, "remaining", [sh.account]);
    const result = await this.send(buyer, this.checkout, CHECKOUT, "pay", [sh.account, orderId, amount]);
    if (!result.ok) return { ok: false, holdback: 0n, result };
    const paid = result.logs.find((l) => l.event === "Paid");
    const holdback = (paid?.args.holdback as bigint) ?? 0n;
    const want = bps > 0n ? min((amount * bps) / 10_000n, remaining) : 0n;
    if (holdback !== want) this.violate("split", `Sale of ${tusd(amount)}: holdback ${tusd(holdback)}, expected ${tusd(want)}.`);
    this.salesIndex.push({ shop, payer: buyer.toLowerCase(), amount, blockTime: this.now });
    this.counters.sales++;
    this.counters.holdbackRepaid += holdback;
    return { ok: true, holdback, result };
  }

  /** The agent's request flow: may it sign, is there an offer to reuse, then features → decide → sign. */
  private async request(shop: ShopKey, i: number): Promise<void> {
    const sh = this.cast.shops[shop];
    const name = SHOPS[shop].name;
    const registered = await this.chain.read<boolean>(this.checkout, CHECKOUT, "isRegistered", [sh.account]);
    if (!registered) return this.refuse(i, name, "refused_not_registered");
    const onChain = {
      agent: await this.chain.read<Address>(this.pool, POOL, "agent"),
      expiry: Number(await this.chain.read<bigint>(this.pool, POOL, "agentExpiry")),
      revoked: await this.chain.read<boolean>(this.pool, POOL, "agentRevoked"),
    };
    const status = agentStatusOf(this.cast.agent.address, onChain, this.now);
    if (!canSign(status)) return this.refuse(i, name, `refused_agent_${status}`);

    const pool = await this.poolState(sh.account);
    const reuse = [...this.offers].reverse().find((o) => o.shop === shop && o.signer === "agent" && !o.tampered && o.decision);
    if (reuse && (await this.stillOpen(reuse, pool))) {
      this.counters.offersSigned += 0;
      return this.log({ action: i, actor: "Agent", title: `Returns ${possessive(name)} open offer #${reuse.id}`, layer: "agent", code: "reused", offerId: reuse.id });
    }

    const features = this.features(shop);
    const decision = decide(features, pool);
    const rationale = templateRationale(decision, features);
    if (decision.decision === "decline") {
      this.counters.declines++;
      this.decisions.push({ shop, at: this.now, decision, features, rationale });
      return this.log({
        action: i,
        actor: "Agent",
        title: `Declines ${name} · ${decision.reasons[0]!.replace(/_/g, " ")}`,
        detail: rationale,
        layer: "agent",
        code: `decline:${decision.reasons[0]}`,
        reason: rationale,
      });
    }

    const t = decision.terms;
    const offer = { merchant: sh.account, principal: t.principal, feeBps: t.feeBps, holdbackBps: t.holdbackBps, termDays: t.termDays, nonce: this.rng.u256(), expiresAt: BigInt(this.now + OFFER_TTL_S) };
    const hash = offerHash(SIM_CHAIN_ID, this.pool, offer);
    const onChainHash = await this.chain.read<Hex>(this.pool, POOL, "hashOffer", [offer]);
    if (hash !== onChainHash) throw new Error("offer hash mismatch between the agent's code and the pool");
    const signature = await signOffer(this.cast.agent, SIM_CHAIN_ID, this.pool, offer);
    const o: SimOffer = { id: this.offers.length + 1, shop, signer: "agent", ...offer, signature, decision };
    this.offers.push(o);
    this.counters.offersSigned++;
    this.decisions.push({ shop, at: this.now, decision, features, rationale, offerId: o.id });
    this.checkAgentBounds(o, pool);
    return this.log({
      action: i,
      actor: "Agent",
      title: `Offers ${name} ${tusd(t.principal)} tUSD8 · Tier ${decision.tier} · ${pct(t.feeBps)} fee · ${pct(t.holdbackBps)} of sales`,
      detail: rationale,
      layer: "agent",
      code: `offer:${decision.tier}`,
      reason: rationale,
      offerId: o.id,
    });
  }

  private async craft(a: Extract<Action, { kind: "craft" }>, i: number): Promise<void> {
    const sh = this.cast.shops[a.shop];
    const base = a.from ? this.offers.find((o) => o.id === a.from) : undefined;
    const terms = { principal: 300_000n, feeBps: 900, holdbackBps: 1500, termDays: 45, ...a.terms };
    const offer = {
      merchant: sh.account,
      ...terms,
      nonce: base?.nonce ?? this.rng.u256(),
      expiresAt: BigInt(this.now + (a.ttlSeconds ?? OFFER_TTL_S)),
    };
    const key = a.signer === "agent" ? this.cast.agent : this.cast.attacker;
    const signature = await signOffer(key, SIM_CHAIN_ID, this.pool, offer);
    const o: SimOffer = { id: this.offers.length + 1, shop: a.shop, signer: a.signer, ...offer, signature };
    this.offers.push(o);
    const who = a.signer === "agent" ? "Stolen agent key" : "Attacker's own key";
    return this.log({
      action: i,
      actor: a.signer === "agent" ? "Rogue agent" : "Attacker",
      title: `${who} signs ${tusd(offer.principal)} tUSD8 for ${SHOPS[a.shop].name} · ${pct(offer.feeBps)} · ${pct(offer.holdbackBps)} · ${offer.termDays} days${a.ttlSeconds ? ` · lives ${describeSpan(a.ttlSeconds)}` : ""}`,
      detail: a.signer === "agent" ? "The agent's code would never sign this; here its key is used directly, to show the chain still holds the line." : undefined,
      layer: "world",
      code: "crafted",
      offerId: o.id,
    });
  }

  private async accept(a: Extract<Action, { kind: "accept" }>, i: number): Promise<void> {
    const o = this.pickOffer(a.offer, a.shop);
    const caller = a.as ? this.actorAddress(a.as) : this.cast.shops[a.shop].account;
    const callerName = a.as ? actorName(a.as) : SHOPS[a.shop].name;
    if (!o) return this.log({ action: i, actor: callerName, title: "Has no offer to accept", layer: "world", code: "ok" });
    const pre = {
      paused: await this.chain.read<boolean>(this.pool, POOL, "paused"),
      revoked: await this.chain.read<boolean>(this.pool, POOL, "agentRevoked"),
      expiry: await this.chain.read<bigint>(this.pool, POOL, "agentExpiry"),
    };
    const offer = { merchant: o.merchant, principal: o.principal, feeBps: o.feeBps, holdbackBps: o.holdbackBps, termDays: o.termDays, nonce: o.nonce, expiresAt: o.expiresAt };
    const r = await this.send(caller, this.pool, POOL, "acceptOffer", [offer, o.signature]);
    if (r.ok) {
      this.counters.accepted++;
      if (this.acceptedNonces.has(o.nonce)) this.violate("nonce", `Nonce of offer #${o.id} accepted twice.`);
      this.acceptedNonces.add(o.nonce);
      if (pre.paused || pre.revoked || this.chain.time >= pre.expiry) this.violate("authority", `Offer #${o.id} accepted while paused, revoked or expired.`);
      const l = await this.limits();
      const out = await this.chain.read<bigint>(this.pool, POOL, "outstandingPrincipal");
      const today = await this.chain.read<bigint>(this.pool, POOL, "dailyOriginated", [this.chain.time / BigInt(DAY)]);
      if (o.principal > l.maxPerMerchant || out > l.maxExposure || today > l.dailyCap) this.violate("limits", `Offer #${o.id} pushed past a limit.`);
    } else {
      this.counters.rejectedByChain++;
      if (o.signer === "attacker" || o.tampered || a.as || !o.decision) this.counters.attacksBlocked++;
    }
    const title = `${callerName} submits offer #${o.id} (${tusd(o.principal)} tUSD8) to the pool`;
    return this.logCall(i, callerName, title, r, r.ok ? `${tusd(o.principal)} tUSD8 paid to ${possessive(SHOPS[o.shop].name)} payout address.` : undefined, o.id);
  }

  // ------------------------------------------------------------------------------------------- the agent

  /** The agent's feature fold over this chain's sales, windows ending now (same maths as the live agent). */
  features(shop: ShopKey): Features {
    const sh = this.cast.shops[shop];
    const own = new Set([sh.account.toLowerCase(), sh.payout.toLowerCase(), sh.altPayout.toLowerCase()]);
    const from30 = this.now - 30 * DAY + 1;
    const sales = this.salesIndex.filter((s) => s.shop === shop && s.blockTime >= from30 && s.blockTime <= this.now);
    const payers = new Set(sales.map((s) => s.payer));
    const funded = new Set(this.fundIndex.filter((f) => own.has(f.from) && payers.has(f.to) && f.blockTime >= from30).map((f) => f.to));
    return foldFeatures({
      merchant: sh.account,
      asOf: { time: this.now, block: Number(this.chain.number) },
      sales,
      funded,
      own,
      writtenOff: this.history[shop].writtenOff,
      delinquentThenClosed: this.history[shop].delinquentThenClosed,
    });
  }

  private async poolState(merchant: Address): Promise<PoolState> {
    const l = await this.limits();
    const adv = await this.chain.read<AdvanceView>(this.pool, POOL, "activeAdvance", [merchant]);
    return {
      limits: { ...l },
      idleCash: await this.chain.read<bigint>(this.pool, POOL, "idleCash"),
      outstandingPrincipal: await this.chain.read<bigint>(this.pool, POOL, "outstandingPrincipal"),
      dailyOriginatedToday: await this.chain.read<bigint>(this.pool, POOL, "dailyOriginated", [this.chain.time / BigInt(DAY)]),
      advanceStatus: Number(adv.status),
    };
  }

  /** Mirrors the service's offer reuse: unexpired, unused, and still inside the pool's current limits. */
  private async stillOpen(o: SimOffer, pool: PoolState): Promise<boolean> {
    if (o.expiresAt <= this.chain.time) return false;
    if (await this.chain.read<boolean>(this.pool, POOL, "usedNonce", [o.nonce])) return false;
    const l = pool.limits;
    return (
      (pool.advanceStatus === 0 || pool.advanceStatus === 2) &&
      o.principal <= l.maxPerMerchant &&
      o.principal <= pool.idleCash &&
      pool.outstandingPrincipal + o.principal <= l.maxExposure &&
      pool.dailyOriginatedToday + o.principal <= l.dailyCap
    );
  }

  private checkAgentBounds(o: SimOffer, pool: PoolState) {
    const l = pool.limits;
    const ok =
      o.principal > 0n &&
      o.principal <= l.maxPerMerchant &&
      pool.outstandingPrincipal + o.principal <= l.maxExposure &&
      pool.dailyOriginatedToday + o.principal <= l.dailyCap &&
      o.principal <= pool.idleCash &&
      o.feeBps >= l.minFeeBps && o.feeBps <= l.maxFeeBps &&
      o.holdbackBps >= l.minHoldbackBps && o.holdbackBps <= l.maxHoldbackBps &&
      o.termDays >= l.minTermDays && o.termDays <= l.maxTermDays &&
      o.expiresAt - this.chain.time <= 3600n;
    if (!ok) this.violate("agentBounds", `The agent signed offer #${o.id} outside the pool's limits.`);
  }

  private refuse(i: number, actor: string, code: string): void {
    this.counters.refusals++;
    return this.log({ action: i, actor: "Agent", title: `Refuses to underwrite ${actor}`, layer: "agent", code });
  }

  // ------------------------------------------------------------------------------------------ invariants

  private async checkInvariants(): Promise<void> {
    const supply = await this.chain.read<bigint>(this.token, TOKEN, "totalSupply");
    let sum = 0n;
    for (const [addr, posted] of this.postings) {
      if (addr === ZERO) continue;
      const bal = await this.chain.read<bigint>(this.token, TOKEN, "balanceOf", [addr]);
      if (bal !== posted) this.violate("conservation", `${addr}: postings ${tusd(posted)}, balance ${tusd(bal)}.`);
      sum += bal;
    }
    if (sum !== supply) this.violate("conservation", `Balances sum to ${tusd(sum)} but supply is ${tusd(supply)}.`);

    const idle = await this.chain.read<bigint>(this.pool, POOL, "idleCash");
    const out = await this.chain.read<bigint>(this.pool, POOL, "outstandingPrincipal");
    const total = await this.chain.read<bigint>(this.pool, POOL, "totalAssets");
    const held = await this.chain.read<bigint>(this.token, TOKEN, "balanceOf", [this.pool]);
    if (total !== idle + out || held < idle) this.violate("books", `Total ${tusd(total)}, idle ${tusd(idle)}, out ${tusd(out)}, held ${tusd(held)}.`);

    let open = 0n;
    for (const k of SHOP_KEYS) {
      const adv = await this.chain.read<AdvanceView>(this.pool, POOL, "activeAdvance", [this.cast.shops[k].account]);
      const st = Number(adv.status);
      if (st === 1 || st === 3) open += adv.principal - adv.principalRepaid;
      if (adv.repaid > adv.owed) this.violate("overRepay", `${SHOPS[k].name} repaid ${tusd(adv.repaid)} of ${tusd(adv.owed)}.`);
      const prev = this.lastStatus[k];
      if (st !== prev) {
        if (!ALLOWED_STEPS.has(`${prev}>${st}`)) this.violate("ladder", `${SHOPS[k].name}: ${STATUS[prev]} → ${STATUS[st]}.`);
        if (st === 3) this.history[k].delinquentAdvance = adv.id;
        if (st === 2 && prev === 3) this.history[k].delinquentThenClosed = true;
        if (st === 4) this.history[k].writtenOff = true;
        this.lastStatus[k] = st;
      }
    }
    if (open !== out) this.violate("outstanding", `Advances owe ${tusd(open)} of principal; the pool says ${tusd(out)}.`);
  }

  private violate(id: InvariantId, detail: string) {
    const seq = this.events.length;
    this.violations.push({ seq, invariant: id, detail });
    if (!this.invariantFirstFail.has(id)) this.invariantFirstFail.set(id, seq);
    this.halted = true;
  }

  invariantStatus(): { id: InvariantId; label: string; detail: string; ok: boolean; at?: number }[] {
    return INVARIANTS.map((v) => ({ ...v, ok: !this.invariantFirstFail.has(v.id), at: this.invariantFirstFail.get(v.id) }));
  }

  // ------------------------------------------------------------------------------------------- snapshot

  async snapshot(): Promise<Snapshot> {
    const r = <T,>(fn: string, args: unknown[] = []) => this.chain.read<T>(this.pool, POOL, fn, args);
    const agentAddr = await r<Address>("agent");
    const expiry = Number(await r<bigint>("agentExpiry"));
    const revoked = await r<boolean>("agentRevoked");
    const totalShares = await r<bigint>("totalShares");
    const totalAssets = await r<bigint>("totalAssets");
    const shops = {} as Snapshot["shops"];
    for (const k of SHOP_KEYS) {
      const sh = this.cast.shops[k];
      const adv = await r<AdvanceView>("activeAdvance", [sh.account]);
      const bal = (await this.chain.read<bigint>(this.token, TOKEN, "balanceOf", [sh.payout])) + (await this.chain.read<bigint>(this.token, TOKEN, "balanceOf", [sh.altPayout]));
      const mine = this.salesIndex.filter((s) => s.shop === k);
      shops[k] = {
        name: SHOPS[k].name,
        account: sh.account,
        payout: sh.payout,
        advance: { ...adv, status: Number(adv.status) },
        remaining: await r<bigint>("remaining", [sh.account]),
        payoutBalance: bal,
        sales: mine.length,
        volume: mine.reduce((t, s) => t + s.amount, 0n),
      };
    }
    const lenders = {} as Snapshot["lenders"];
    for (const l of ["lender1", "lender2"] as const) {
      const shares = await r<bigint>("sharesOf", [this.cast.lenders[l]]);
      lenders[l] = {
        shares,
        value: totalShares === 0n ? 0n : (shares * totalAssets) / totalShares,
        wallet: await this.chain.read<bigint>(this.token, TOKEN, "balanceOf", [this.cast.lenders[l]]),
      };
    }
    return {
      time: this.now,
      pool: {
        idleCash: await r<bigint>("idleCash"),
        outstanding: await r<bigint>("outstandingPrincipal"),
        totalAssets,
        totalShares,
        poolBalance: await this.chain.read<bigint>(this.token, TOKEN, "balanceOf", [this.pool]),
        paused: await r<boolean>("paused"),
        dailyToday: await r<bigint>("dailyOriginated", [this.chain.time / BigInt(DAY)]),
        limits: await this.limits(),
        agent: { address: agentAddr, expiry, revoked, status: agentStatusOf(this.cast.agent.address, { agent: agentAddr, expiry, revoked }, this.now) },
      },
      shops,
      lenders,
      counters: { ...this.counters },
    };
  }

  // ------------------------------------------------------------------------------------------- plumbing

  private async limits(): Promise<Limits> {
    return this.chain.read<Limits>(this.pool, POOL, "limits");
  }

  private pickOffer(id?: number, shop?: ShopKey): SimOffer | undefined {
    if (id) return this.offers.find((o) => o.id === id);
    return [...this.offers].reverse().find((o) => !shop || o.shop === shop);
  }

  private actorAddress(a: ActorKey): Address {
    const c = this.cast;
    if (a === "owner") return c.owner.address;
    if (a === "agent") return c.agent.address;
    if (a === "attacker" || a === "anyone") return c.attacker.address;
    if (a === "lender1" || a === "lender2") return c.lenders[a];
    return c.shops[a].account;
  }

  /** A state-changing call; Transfer logs become postings. */
  private async send(from: Address, to: Address, abi: Abi, fn: string, args: readonly unknown[]): Promise<CallResult> {
    const r = await this.chain.send(from, to, abi, fn, args);
    if (r.ok) for (const l of r.logs) this.post(l);
    return r;
  }

  private async must(from: Address, to: Address, abi: Abi, fn: string, args: readonly unknown[]): Promise<void> {
    const r = await this.send(from, to, abi, fn, args);
    if (!r.ok) throw new Error(`setup call ${fn} reverted with ${r.code}`);
  }

  private post(l: SimLog) {
    if (l.event !== "Transfer" || l.address.toLowerCase() !== this.token.toLowerCase()) return;
    const from = (l.args.from as string).toLowerCase();
    const to = (l.args.to as string).toLowerCase();
    const v = l.args.value as bigint;
    this.postings.set(from, (this.postings.get(from) ?? 0n) - v);
    this.postings.set(to, (this.postings.get(to) ?? 0n) + v);
    if (from !== ZERO) this.fundIndex.push({ from, to, blockTime: this.now });
  }

  private logCall(i: number, actor: string, title: string, r: CallResult, okDetail?: string, offerId?: number) {
    this.log({ action: i, actor, title, layer: "contract", code: r.ok ? "ok" : r.code, detail: r.ok ? okDetail : undefined, offerId });
  }

  private log(e: { action: number; actor: string; title: string; detail?: string; layer: Layer; code: string; reason?: string; offerId?: number }) {
    const copy = CODE_COPY[e.code] ?? CODE_COPY[e.code.split(":")[0]!] ?? { reason: e.code };
    this.events.push({
      seq: this.events.length,
      at: this.now,
      action: e.action,
      actor: e.actor,
      title: e.title,
      detail: e.detail,
      layer: e.layer,
      result: { ok: !isRefusal(e.code), code: e.code, reason: e.reason ?? copy.reason, check: copy.check },
      offerId: e.offerId,
    });
  }
}

// -------------------------------------------------------------------------------------------------- helpers

const ZERO = "0x0000000000000000000000000000000000000000";
const min = (a: bigint, b: bigint) => (a < b ? a : b);


/** A code is a refusal unless it is ok, an offer, a reuse or a crafted offer. Declines are refusals. */
export function isRefusal(code: string): boolean {
  return !(code === "ok" || code === "reused" || code === "crafted" || code.startsWith("offer"));
}

export function tusd(raw: bigint): string {
  const s = formatUnits(raw, 6);
  const [w, f = ""] = s.split(".");
  return `${w}.${(f + "00").slice(0, Math.max(2, f.replace(/0+$/, "").length))}`;
}
const pct = (bps: number) => `${bps / 100}%`;

function describeSpan(secs: number): string {
  if (secs % DAY === 0) return `${secs / DAY} day${secs === DAY ? "" : "s"}`;
  if (secs % 3600 === 0) return `${secs / 3600} hour${secs === 3600 ? "" : "s"}`;
  return `${Math.round(secs / 60)} minutes`;
}

function lenderName(l: LenderKey) {
  return l === "lender1" ? "Lender 1" : "Lender 2";
}

export function actorName(a: ActorKey): string {
  if (a === "owner") return "Owner";
  if (a === "agent") return "Agent";
  if (a === "attacker") return "Attacker";
  if (a === "anyone") return "Anyone";
  if (a === "lender1" || a === "lender2") return lenderName(a);
  return SHOPS[a].name;
}

/** JSON with bigints, for export and the saved session. */
export function toJson(v: unknown): string {
  return JSON.stringify(v, (_, x) => (typeof x === "bigint" ? `${x}n` : x));
}
export function fromJson<T>(s: string): T {
  return JSON.parse(s, (_, x) => (typeof x === "string" && /^-?\d+n$/.test(x) ? BigInt(x.slice(0, -1)) : x)) as T;
}
