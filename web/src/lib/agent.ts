/**
 * The agent's HTTP API, as the web app uses it. Read-only except POST /offers (a merchant's signed request).
 * Amounts arrive as decimal strings of raw 6-decimal units; they become bigints at the edge of the page.
 */

/** Where the agent listens. The agent must list this app's origin in CORS_ORIGINS. */
export const AGENT_URL = (process.env.NEXT_PUBLIC_AGENT_URL?.trim() || "http://localhost:18787").replace(/\/+$/, "");

export type HealthStatus = "ok" | "stale" | "rpc_down";
export interface Health {
  safeHead: number | null;
  cursors: Record<string, number>;
  lag: number | null;
  status: HealthStatus;
  agent: string;
}

export interface Sale {
  orderId: string;
  payer: string;
  amount: string;
  holdback: string;
  blockNumber: number;
  blockTime: number;
  txHash: string;
  logIndex: number;
  /** The advance repayment this sale's holdback made, split as the pool split it. Null when no advance was open. */
  repayment?: SaleRepayment | null;
}
export interface SaleRepayment {
  advanceId: string;
  amount: string;
  principalPart: string;
  feePart: string;
}
/** A sale from the buyer's side: the shop it paid. */
export interface Purchase extends Sale {
  merchant: string;
}
export interface PurchasesPage {
  asOfBlock: number;
  purchases: Purchase[];
  next: string | null;
}
export interface SalesPage {
  asOfBlock: number;
  sales: Sale[];
  next: string | null;
}

export interface TxPoint {
  txHash: string;
  blockNumber: number;
  blockTime: number;
  logIndex: number;
}
export interface Repayment extends TxPoint {
  amount: string;
  remaining: string;
  orderId: string | null;
}
export interface Advance {
  advanceId: string;
  offerHash: string;
  principal: string;
  fee: string;
  owed: string;
  repaid: string;
  remaining: string;
  holdbackBps: number;
  termEnd: number;
  status: "active" | "delinquent" | "repaid" | "written_off";
  accepted: TxPoint;
  closed: TxPoint | null;
  delinquent: TxPoint | null;
  writtenOff: TxPoint | null;
  repayments: Repayment[];
}
export interface AdvanceBody {
  asOfBlock: number;
  advance: Advance | null;
}

export interface Day {
  date: string;
  sales: number;
  volume: string;
}
export interface DaysBody {
  asOfBlock: number;
  asOfTime: number;
  days: Day[];
}

export type TierName = "A" | "B" | "C";
export interface TierRow {
  tier: TierName;
  minSales: number;
  minDays: number;
  feeBps: number;
  holdbackBps: number;
  termDays: number;
}
export interface Features {
  count30: number;
  activeDays30: number;
  payers30: number;
  volume30: string;
  /** 30-day volume less wash trading; what offers are sized from. */
  organic30?: string;
  washShareBps: number;
  topPayerShareBps: number;
  writtenOff: boolean;
  delinquentThenClosed: boolean;
}
export interface FeaturesBody {
  features: Features;
  tier: TierName | null;
  asOfBlock: number;
  tiers: TierRow[];
}

export interface OfferStruct {
  merchant: string;
  principal: string;
  feeBps: number;
  holdbackBps: number;
  termDays: number;
  nonce: string;
  expiresAt: number;
}
export interface Terms {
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
  reasons: string[];
  tier?: TierName;
  terms?: Terms;
  offer?: OfferStruct;
  offerHash?: string;
  signature?: string;
  asOfBlock: number;
  rationale: string | null;
}

export interface Decision {
  id: number;
  merchant: string;
  createdAt: number;
  asOfBlock: number;
  decision: "offer" | "decline";
  reasons: string[];
  tier: TierName | null;
  terms: Terms | null;
  /** The features the decision was made on. */
  features: Features;
  rationale: string | null;
  rationaleSource: "llm" | "template" | null;
  offerHash: string | null;
  acceptTxHash: string | null;
}
export interface DecisionsBody {
  asOfBlock: number | null;
  decisions: Decision[];
}

export interface PoolRow extends TxPoint {
  kind: "deposit" | "withdraw" | "advance" | "repaid";
  amount: string;
  /** The lender (deposit, withdraw) or the merchant (advance, repaid). */
  account: string;
  advanceId: string | null;
  principalPart: string | null;
  feePart: string | null;
  /** For a repayment made by a sale: that sale. `holdback` went to the pool, the rest to the shop. Null for a prepayment. */
  sale: { orderId: string; payer: string; amount: string; holdback: string } | null;
}
export interface PoolBody {
  asOfBlock: number;
  totals: { deposited: string; withdrawn: string; advanced: string; repaid: string; principalRepaid: string; feeIncome: string };
  /** Newest first. */
  rows: PoolRow[];
}

/** An owner action on the pool, from its event. `by` is "watchdog" when the watchdog's session key sent it. */
export interface ControlEvent extends TxPoint {
  event: "AgentSet" | "AgentRevoked" | "Paused" | "Unpaused" | "LimitsSet" | "WrittenOff" | "OwnershipTransferred";
  args: Record<string, string>;
  by: "watchdog" | null;
}
export interface ControlsBody {
  asOfBlock: number;
  controls: ControlEvent[];
}

/** The pool owner's ERC-4337 smart account and the watchdog's session on it (GET /watchdog). */
export interface WatchdogBody {
  armed: boolean;
  session: {
    account: string;
    owner: string;
    root: string;
    key: string;
    target: string;
    selectors: string[];
    selectorNames: string[];
    validAfter: number;
    validUntil: number;
    revoked: boolean;
    /** Native wei in the EntryPoint for the account's gas. */
    deposit: string;
  } | null;
  rules: { rule: string; description: string }[];
  dailyPrincipalLimit?: string;
  lastCheckAt?: number | null;
  watchingFromBlock?: number | null;
  actions: {
    key: string;
    createdAt: number;
    kind: "revoke" | "drill";
    rule: string;
    reason: string;
    txHash: string | null;
    status: "sending" | "sent" | "failed";
    error: string | null;
  }[];
}

/** An error the agent returned, with its code (`rate_limited`, `index_stale`, …) and HTTP status. */
export class AgentError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
    this.name = "AgentError";
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${AGENT_URL}${path}`, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  } catch {
    throw new AgentError("unreachable", 0);
  }
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new AgentError(body.error ?? `http_${res.status}`, res.status);
  return body as T;
}

/** A shop registered on the checkout, as the agent's directory has it (GET /merchants). */
export interface ShopEntry {
  address: string;
  name: string | null;
  category: string | null;
  registeredBlock: number;
  sales30: number;
  volume30: string;
}
export interface ShopsBody {
  asOfBlock: number;
  merchants: ShopEntry[];
}
export interface ShopProfileBody {
  profile: { merchant: string; name: string; category: string; issuedAt: number };
}

/** The categories a shop can pick (the agent's list; anything else is refused). */
export const SHOP_CATEGORIES = ["Groceries", "Food & drink", "Fashion", "Electronics", "Beauty", "Services", "Crafts", "Other"] as const;

export const agent = {
  health: () => call<Health>("/health"),
  sales: (m: string, limit = 50) => call<SalesPage>(`/merchants/${m}/sales?limit=${limit}`),
  advance: (m: string) => call<AdvanceBody>(`/merchants/${m}/advance`),
  days: (m: string, days = 35) => call<DaysBody>(`/merchants/${m}/days?days=${days}`),
  features: (m: string) => call<FeaturesBody>(`/merchants/${m}/features`),
  pool: (limit = 50) => call<PoolBody>(`/pool?limit=${limit}`),
  controls: (limit = 50) => call<ControlsBody>(`/controls?limit=${limit}`),
  watchdog: () => call<WatchdogBody>("/watchdog"),
  purchases: (payer: string, limit = 50) => call<PurchasesPage>(`/payers/${payer}/purchases?limit=${limit}`),
  decisions: (limit = 100) => call<DecisionsBody>(`/decisions?limit=${limit}`),
  shops: () => call<ShopsBody>("/merchants"),
  /** Names a shop: the profile must be signed by the shop's own wallet (EIP-712 "Ahead Shops" ShopProfile). */
  saveProfile: (m: string, body: { profile: { merchant: string; name: string; category: string; issuedAt: number }; signature: string }) =>
    call<ShopProfileBody>(`/merchants/${m}/profile`, { method: "POST", body: JSON.stringify(body) }),
  /** The merchant's open offer, or null when there is none. */
  currentOffer: async (m: string) => {
    try {
      return await call<OfferResult>(`/offers/${m}`);
    } catch (err) {
      if (err instanceof AgentError && err.status === 404) return null;
      throw err;
    }
  },
  requestOffer: (body: { merchant: string; request: { merchant: string; issuedAt: number; requestId: string }; signature: string }) =>
    call<OfferResult>("/offers", { method: "POST", body: JSON.stringify(body) }),
};
