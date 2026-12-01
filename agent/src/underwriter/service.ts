import { getAddress, recoverTypedDataAddress, type Address, type Hex, type LocalAccount } from "viem";
import type { Logger } from "../log";
import type { Health } from "../indexer/sync";
import type { Statement, Store } from "../store/Store";
import { canSign, type AgentMonitor } from "./agentStatus";
import type { Offer, PoolReader } from "./chain";
import { computeFeatures, type Features } from "./features";
import { OFFER_TTL_S, offerHash, offerTypedData, randomNonce, signOffer } from "./offers";
import { baseTier, decide, tierAfterHistory, type Decision, type PoolState, type Terms, type Tier } from "./policy";

/** Why a request was refused before any underwriting ran. Nothing is signed or stored for a refusal. */
export class RefusedError extends Error {
  constructor(
    readonly code: string,
    readonly httpStatus = 503,
  ) {
    super(`refused: ${code}`);
    this.name = "RefusedError";
  }
}

export interface OfferJson {
  merchant: Address;
  principal: string;
  feeBps: number;
  holdbackBps: number;
  termDays: number;
  nonce: string;
  expiresAt: number;
}

export interface TermsJson {
  principal: string;
  feeBps: number;
  holdbackBps: number;
  termDays: number;
  fee: string;
  totalOwed: string;
}

export interface OfferResult {
  decisionId: number;
  decision: "offer" | "decline";
  /** True when an earlier, still-valid offer was returned instead of a new one. */
  reused: boolean;
  reasons: string[];
  tier?: Tier;
  terms?: TermsJson;
  offer?: OfferJson;
  offerHash?: Hex;
  signature?: Hex;
  features: Features;
  asOfBlock: number;
  rationale: string | null;
  rationaleSource: "llm" | "template" | null;
}

/** Writes the rationale for a decision. Its text never changes the terms (added with the LLM step). */
export type RationaleWriter = (input: { decision: Decision; features: Features }) => Promise<{ text: string; source: "llm" | "template" }>;

export interface UnderwriterDeps {
  store: Store;
  indexer: { health(): Health; safeHead: bigint | undefined };
  reader: PoolReader;
  monitor: AgentMonitor;
  account: LocalAccount | undefined;
  chainId: number;
  pool: Address;
  rationale?: RationaleWriter;
  /** Wall clock for created_at (unix seconds). */
  now?: () => number;
  log?: Logger;
}

const termsJson = (t: Terms): TermsJson => ({
  principal: t.principal.toString(),
  feeBps: t.feeBps,
  holdbackBps: t.holdbackBps,
  termDays: t.termDays,
  fee: t.fee.toString(),
  totalOwed: t.totalOwed.toString(),
});

interface OfferRow {
  offer_hash: Hex;
  merchant: string;
  principal: string;
  fee_bps: number;
  holdback_bps: number;
  term_days: number;
  nonce: string;
  expires_at: number;
  signature: Hex;
  decision_id: number;
}

interface DecisionRow {
  id: number;
  decision: "offer" | "decline";
  reasons_json: string;
  tier: Tier | null;
  terms_json: string | null;
  features_json: string;
  as_of_block: number;
  rationale: string | null;
  rationale_source: "llm" | "template" | null;
  offer_hash: Hex | null;
}

export class Underwriter {
  /** One request per merchant at a time, so a merchant never ends up with two open offers. */
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly blockTimes = new Map<bigint, number>();

  constructor(private readonly d: UnderwriterDeps) {}

  /** Refuses unless the index is fresh and this service may sign. */
  gate(opts: { needSigner: boolean }): void {
    const h = this.d.indexer.health();
    if (h.status === "rpc_down") throw new RefusedError("rpc_down");
    if (h.status !== "ok" || this.d.indexer.safeHead === undefined) throw new RefusedError("index_stale");
    if (opts.needSigner) {
      const s = this.d.monitor.status();
      if (!this.d.account || !canSign(s)) throw new RefusedError(`agent_${this.d.account ? s : "missing"}`);
    }
  }

  /** Feature set and the tier the merchant would reach now. Signs and stores nothing. */
  async preview(merchantIn: string): Promise<{ features: Features; tier: Tier | null; asOfBlock: number }> {
    this.gate({ needSigner: false });
    const features = await this.features(getAddress(merchantIn));
    return { features, tier: tierAfterHistory(baseTier(features), features) ?? null, asOfBlock: features.asOfBlock };
  }

  /** Underwrites one merchant: returns the still-valid open offer, or runs the policy again. */
  async requestOffer(merchantIn: string): Promise<OfferResult> {
    const merchant = getAddress(merchantIn);
    const key = merchant.toLowerCase();
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(() => this.underwrite(merchant));
    this.locks.set(key, run);
    try {
      return await run;
    } finally {
      if (this.locks.get(key) === run) this.locks.delete(key);
    }
  }

  /** The merchant's current open offer, if any (no chain checks). */
  async currentOffer(merchantIn: string): Promise<OfferResult | null> {
    const m = getAddress(merchantIn).toLowerCase();
    const [row] = await this.d.store.query<OfferRow>(
      `SELECT * FROM offers WHERE merchant = ? AND status = 'open' AND expires_at > ? ORDER BY created_at DESC LIMIT 1`,
      [m, this.wallNow()],
    );
    return row ? this.fromStored(row) : null;
  }

  async decisions(limit: number): Promise<Record<string, unknown>[]> {
    // acceptTxHash: the transaction that accepted this decision's offer, once OfferAccepted is indexed.
    const rows = await this.d.store.query<DecisionRow & { merchant: string; created_at: number; accept_tx_hash: string | null }>(
      `SELECT d.*,
              (SELECT e.tx_hash FROM ahead_events e
                WHERE d.offer_hash IS NOT NULL AND e.event = 'OfferAccepted'
                  AND json_extract(e.args_json, '$.offerHash') = lower(d.offer_hash)
                ORDER BY e.block_number LIMIT 1) AS accept_tx_hash
         FROM decisions d ORDER BY d.id DESC LIMIT ?`,
      [limit],
    );
    return rows.map((r) => ({
      id: r.id,
      merchant: r.merchant,
      createdAt: r.created_at,
      asOfBlock: r.as_of_block,
      decision: r.decision,
      reasons: JSON.parse(r.reasons_json),
      tier: r.tier,
      terms: r.terms_json ? JSON.parse(r.terms_json) : null,
      features: JSON.parse(r.features_json),
      rationale: r.rationale,
      rationaleSource: r.rationale_source,
      offerHash: r.offer_hash,
      acceptTxHash: r.accept_tx_hash,
    }));
  }

  private wallNow(): number {
    return this.d.now?.() ?? Math.floor(Date.now() / 1000);
  }

  private async features(merchant: Address): Promise<Features> {
    const head = this.d.indexer.safeHead!;
    let time = this.blockTimes.get(head);
    if (time === undefined) {
      time = await this.d.reader.blockTime(head);
      this.blockTimes.clear();
      this.blockTimes.set(head, time);
    }
    return computeFeatures(this.d.store, merchant, { time, block: Number(head) });
  }

  private async underwrite(merchant: Address): Promise<OfferResult> {
    this.gate({ needSigner: true });
    const now = await this.d.reader.chainTime();
    const pool = await this.d.reader.poolState(merchant, now);

    const reusable = await this.reusableOffer(merchant, pool, now);
    if (reusable) return reusable;

    const features = await this.features(merchant);
    const decision = decide(features, pool);
    const rationale = this.d.rationale ? await this.d.rationale({ decision, features }) : null;
    const base = {
      merchant: merchant.toLowerCase(),
      created_at: this.wallNow(),
      as_of_block: features.asOfBlock,
      reasons_json: JSON.stringify(decision.reasons),
      tier: decision.tier ?? null,
      features_json: JSON.stringify(features),
      rationale: rationale?.text ?? null,
      rationale_source: rationale?.source ?? null,
    };

    if (decision.decision === "decline") {
      const id = await this.insertDecision({ ...base, decision: "decline", terms_json: null, offer_hash: null });
      this.d.log?.info({ merchant, decisionId: id, reasons: decision.reasons }, "offer declined");
      return {
        decisionId: id,
        decision: "decline",
        reused: false,
        reasons: decision.reasons,
        ...(decision.tier ? { tier: decision.tier } : {}),
        features,
        asOfBlock: features.asOfBlock,
        rationale: base.rationale,
        rationaleSource: base.rationale_source,
      };
    }

    const t = decision.terms;
    const offer: Offer = {
      merchant,
      principal: t.principal,
      feeBps: t.feeBps,
      holdbackBps: t.holdbackBps,
      termDays: t.termDays,
      nonce: randomNonce(),
      expiresAt: BigInt(now + OFFER_TTL_S),
    };
    // The pool's own digest must match ours, or the signature would be useless on-chain.
    const hash = offerHash(this.d.chainId, this.d.pool, offer);
    const onChain = await this.d.reader.hashOffer(offer);
    if (onChain.toLowerCase() !== hash.toLowerCase()) {
      this.d.log?.error({ merchant, local: hash, onChain }, "offer hash mismatch: wrong chain or pool");
      throw new RefusedError("offer_hash_mismatch", 500);
    }
    const signature = await signOffer(this.d.account!, this.d.chainId, this.d.pool, offer);
    const id = await this.insertDecision(
      { ...base, decision: "offer", terms_json: JSON.stringify(termsJson(t)), offer_hash: hash },
      {
        sql: `INSERT INTO offers (offer_hash, merchant, principal, fee_bps, holdback_bps, term_days, nonce, expires_at, signature, decision_id, status, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, last_insert_rowid(), 'open', ?)`,
        params: [hash, base.merchant, t.principal.toString(), t.feeBps, t.holdbackBps, t.termDays, offer.nonce.toString(), Number(offer.expiresAt), signature, base.created_at],
      },
    );
    this.d.log?.info({ merchant, decisionId: id, tier: decision.tier, principal: t.principal.toString(), offerHash: hash }, "offer issued");
    return {
      decisionId: id,
      decision: "offer",
      reused: false,
      reasons: [],
      tier: decision.tier,
      terms: termsJson(t),
      offer: this.offerJson(offer),
      offerHash: hash,
      signature,
      features,
      asOfBlock: features.asOfBlock,
      rationale: base.rationale,
      rationaleSource: base.rationale_source,
    };
  }

  /**
   * The merchant's open offer, if it is unexpired, unused, not yet accepted and still within the pool's
   * current caps and bounds. Any open offer that fails a check is marked accepted, expired or stale.
   */
  private async reusableOffer(merchant: Address, pool: PoolState, now: number): Promise<OfferResult | null> {
    const m = merchant.toLowerCase();
    const rows = await this.d.store.query<OfferRow>(`SELECT * FROM offers WHERE merchant = ? AND status = 'open' ORDER BY created_at DESC`, [m]);
    let found: OfferRow | undefined;
    for (const r of rows) {
      const status = await this.offerStatus(r, pool, now);
      if (status === "open" && !found) found = r;
      else await this.setStatus(r.offer_hash, status === "open" ? "stale" : status);
    }
    return found ? this.fromStored(found, true) : null;
  }

  private async offerStatus(r: OfferRow, pool: PoolState, now: number): Promise<"open" | "accepted" | "expired" | "stale"> {
    const [accepted] = await this.d.store.query<{ n: number }>(
      `SELECT count(*) AS n FROM ahead_events WHERE event = 'OfferAccepted' AND json_extract(args_json, '$.offerHash') = ?`,
      [r.offer_hash.toLowerCase()],
    );
    if (accepted!.n > 0) return "accepted";
    if (r.expires_at <= now) return "expired";
    if (await this.d.reader.usedNonce(BigInt(r.nonce))) return "accepted";
    const p = BigInt(r.principal);
    const l = pool.limits;
    const ok =
      (pool.advanceStatus === 0 || pool.advanceStatus === 2) &&
      p <= l.maxPerMerchant &&
      p <= pool.idleCash &&
      pool.outstandingPrincipal + p <= l.maxExposure &&
      pool.dailyOriginatedToday + p <= l.dailyCap &&
      r.fee_bps >= l.minFeeBps && r.fee_bps <= l.maxFeeBps &&
      r.holdback_bps >= l.minHoldbackBps && r.holdback_bps <= l.maxHoldbackBps &&
      r.term_days >= l.minTermDays && r.term_days <= l.maxTermDays;
    return ok ? "open" : "stale";
  }

  private setStatus(hash: Hex, status: string): Promise<void> {
    return this.d.store.batch([{ sql: `UPDATE offers SET status = ? WHERE offer_hash = ?`, params: [status, hash] }]);
  }

  /** Inserts the decision (and its offer, in the same transaction) and returns the decision id. */
  private async insertDecision(row: Record<string, string | number | null>, offerInsert?: Statement): Promise<number> {
    const cols = Object.keys(row);
    const statements: Statement[] = [
      { sql: `INSERT INTO decisions (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, params: Object.values(row) },
    ];
    if (offerInsert) statements.push(offerInsert);
    await this.d.store.batch(statements);
    const [r] = await this.d.store.query<{ id: number }>(`SELECT max(id) AS id FROM decisions WHERE merchant = ?`, [row.merchant as string]);
    return r!.id;
  }

  private offerJson(o: Offer): OfferJson {
    return {
      merchant: o.merchant,
      principal: o.principal.toString(),
      feeBps: o.feeBps,
      holdbackBps: o.holdbackBps,
      termDays: o.termDays,
      nonce: o.nonce.toString(),
      expiresAt: Number(o.expiresAt),
    };
  }

  private async fromStored(r: OfferRow, reused = false): Promise<OfferResult> {
    const [dec] = await this.d.store.query<DecisionRow>(`SELECT * FROM decisions WHERE id = ?`, [r.decision_id]);
    const offer: Offer = {
      merchant: getAddress(r.merchant),
      principal: BigInt(r.principal),
      feeBps: r.fee_bps,
      holdbackBps: r.holdback_bps,
      termDays: r.term_days,
      nonce: BigInt(r.nonce),
      expiresAt: BigInt(r.expires_at),
    };
    return {
      decisionId: r.decision_id,
      decision: "offer",
      reused,
      reasons: [],
      tier: dec!.tier ?? undefined,
      terms: dec!.terms_json ? JSON.parse(dec!.terms_json) : undefined,
      offer: this.offerJson(offer),
      offerHash: r.offer_hash,
      signature: r.signature,
      features: JSON.parse(dec!.features_json),
      asOfBlock: dec!.as_of_block,
      rationale: dec!.rationale,
      rationaleSource: dec!.rationale_source,
    };
  }
}

/** Recovers the signer of an offer signature (tests and the e2e check use this). */
export function recoverOfferSigner(chainId: number, pool: Address, offer: Offer, signature: Hex): Promise<Address> {
  return recoverTypedDataAddress({ ...offerTypedData(chainId, pool, offer), signature });
}
