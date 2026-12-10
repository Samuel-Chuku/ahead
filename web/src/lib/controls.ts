/**
 * The agent's permissions and the owner's controls, as the pool contract has them: whether the agent may sign
 * right now, until when, within which limits, and every time the owner revoked, reinstated or paused it.
 */

/** The pool's on-chain limits (AheadPool.Limits). Amounts are raw tUSD8 (6 decimals). */
export interface PoolLimits {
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

export type AgentStanding = "active" | "expiring" | "expired" | "revoked";

/** Under this much permission left, the panel warns that the owner has to renew it soon. */
export const EXPIRING_WITHIN_S = 48 * 3600;

/** Revoked wins over expired: a revoke is a decision, an expiry is the clock. */
export function agentStanding(revoked: boolean, expiry: number, now: number): AgentStanding {
  if (revoked) return "revoked";
  if (now >= expiry) return "expired";
  return expiry - now <= EXPIRING_WITHIN_S ? "expiring" : "active";
}

/** Time left, to the hour: `13 d 17 h`, `5 h 12 m`, `48 m`. Never negative. */
export function timeLeft(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} m`;
  return `${m} m`;
}

/** A length of time in whole days or hours: `14 days`, `1 hour`. */
export function duration(seconds: number): string {
  if (seconds % 86_400 === 0) {
    const d = seconds / 86_400;
    return `${d} ${d === 1 ? "day" : "days"}`;
  }
  const h = Math.round(seconds / 3600);
  return `${h} ${h === 1 ? "hour" : "hours"}`;
}

/** The owner actions worth showing, by contract method, in the words a judge reads. */
const CONTROL_LABELS: Record<string, string> = {
  setAgent: "Agent set, permission renewed",
  revokeAgent: "Agent revoked",
  pause: "Pool paused",
  unpause: "Pool unpaused",
  setLimits: "Limits changed",
  writeOff: "Advance written off",
};

export interface ControlAction {
  method: string;
  label: string;
  hash: string;
  /** Unix seconds. */
  at: number;
  /** "watchdog" when the watchdog agent's session key did it. */
  by?: "watchdog" | null;
}

/** The pool's own control events (agent API GET /controls) as actions, newest first. */
const EVENT_METHOD: Record<string, string> = {
  AgentSet: "setAgent",
  AgentRevoked: "revokeAgent",
  Paused: "pause",
  Unpaused: "unpause",
  LimitsSet: "setLimits",
  WrittenOff: "writeOff",
  OwnershipTransferred: "transferOwnership",
};
export function controlEvents(rows: { event: string; txHash: string; blockTime: number; args: Record<string, string>; by: "watchdog" | null }[]): ControlAction[] {
  return rows.flatMap((r) => {
    const method = EVENT_METHOD[r.event];
    if (!method) return [];
    // The pool's first owner is set at deploy (from the zero address): not an action worth listing.
    if (r.event === "OwnershipTransferred" && /^0x0+$/.test(r.args.previousOwner ?? "")) return [];
    const label = r.event === "OwnershipTransferred" ? "Owner changed" : CONTROL_LABELS[method]!;
    return [{ method, label, hash: r.txHash, at: r.blockTime, by: r.by }];
  });
}

/**
 * The owner's control actions from the explorer's list of transactions sent to the pool (Blockscout API v2,
 * newest first): only successful calls to the methods above. Anything malformed is skipped, never thrown.
 */
export function controlActions(items: unknown): ControlAction[] {
  if (!Array.isArray(items)) return [];
  const out: ControlAction[] = [];
  for (const it of items) {
    const t = it as { method?: unknown; hash?: unknown; timestamp?: unknown; status?: unknown };
    if (typeof t.method !== "string" || !(t.method in CONTROL_LABELS)) continue;
    if (t.status !== "ok" || typeof t.hash !== "string" || typeof t.timestamp !== "string") continue;
    const at = Math.floor(Date.parse(t.timestamp) / 1000);
    if (!Number.isFinite(at)) continue;
    out.push({ method: t.method, label: CONTROL_LABELS[t.method], hash: t.hash, at });
  }
  return out;
}
