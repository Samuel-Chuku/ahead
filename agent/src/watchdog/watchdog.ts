import type { Address, Hex } from "viem";
import type { Logger } from "../log";
import type { Store } from "../store/Store";
import type { SessionInfo, WatchdogChain } from "./chain";

/**
 * The watchdog: a second agent with exactly one power, switching the underwriter off. It holds a session key on
 * the pool owner's ERC-4337 smart account that may call only `revokeAgent()` and `pause()` on the pool, and it
 * uses only the first. It can't turn anything back on: only the account's root key can.
 *
 * Rules, checked every 30 s against the index:
 *  - `unknown_offer`: an advance was accepted on an offer this service never signed. The agent key signed it,
 *    so someone else holds the key.
 *  - `daily_principal`: principal accepted in the last 24 hours went above WATCHDOG_DAILY_PRINCIPAL (below the
 *    pool's own daily cap), so the agent is lending faster than it should.
 * Each finding is acted on once (its key is stored), never while the agent is already off, and at most one
 * revoke is attempted per cooldown.
 */

export type WatchdogRule = "unknown_offer" | "daily_principal";

export interface WatchdogAction {
  key: string;
  createdAt: number;
  kind: "revoke" | "drill";
  rule: WatchdogRule | "drill";
  reason: string;
  txHash: string | null;
  status: "sending" | "sent" | "failed";
  error: string | null;
}

export interface WatchdogStatus {
  armed: boolean;
  session: (Omit<SessionInfo, "deposit"> & { deposit: string; selectorNames: string[] }) | null;
  rules: { rule: WatchdogRule; description: string }[];
  dailyPrincipalLimit: string;
  lastCheckAt: number | null;
  watchingFromBlock: number | null;
  actions: WatchdogAction[];
}

const SELECTOR_NAMES: Record<string, string> = { "0x7961803e": "revokeAgent()", "0x8456cb59": "pause()" };

export interface WatchdogDeps {
  store: Store;
  chain?: WatchdogChain;
  /** The pool's agent right now. */
  agentOnChain: () => Promise<{ agent: Address; revoked: boolean }>;
  /** The key this service signs offers with; without it the unknown-offer rule has nothing to compare. */
  myAgent?: Address;
  dailyPrincipalLimit: bigint;
  now?: () => number;
  cooldownMs?: number;
  log?: Logger;
}

export class Watchdog {
  private timer: ReturnType<typeof setInterval> | undefined;
  private session: SessionInfo | null = null;
  private lastCheckAt: number | null = null;
  private lastAttemptMs = 0;
  private running = false;
  private readonly now: () => number;

  constructor(private readonly d: WatchdogDeps) {
    this.now = d.now ?? (() => Math.floor(Date.now() / 1000));
  }

  /** The block from which accepted offers are checked: the index's tip when the watchdog first ran (stored). */
  private async watchFrom(): Promise<number | null> {
    const [row] = await this.d.store.query<{ value: string }>(`SELECT value FROM watchdog_state WHERE key = 'watch_from'`);
    if (row) return Number(row.value);
    const [tip] = await this.d.store.query<{ b: number | null }>(`SELECT max(block_number) AS b FROM ahead_events`);
    if (tip?.b == null) return null;
    await this.d.store.batch([{ sql: `INSERT OR IGNORE INTO watchdog_state (key, value) VALUES ('watch_from', ?)`, params: [String(tip.b)] }]);
    return tip.b;
  }

  /** What the rules find in the index right now: one entry per finding, with a stable key. */
  async findings(): Promise<{ key: string; rule: WatchdogRule; reason: string }[]> {
    const out: { key: string; rule: WatchdogRule; reason: string }[] = [];
    const from = await this.watchFrom();
    if (this.d.myAgent && from !== null) {
      const unknown = await this.d.store.query<{ h: string; tx: string }>(
        `SELECT lower(json_extract(e.args_json, '$.offerHash')) AS h, e.tx_hash AS tx
           FROM ahead_events e
          WHERE e.event = 'OfferAccepted' AND e.block_number > ?
            AND lower(json_extract(e.args_json, '$.offerHash')) NOT IN (SELECT lower(offer_hash) FROM offers)`,
        [from],
      );
      for (const u of unknown)
        out.push({ key: `unknown_offer:${u.h}`, rule: "unknown_offer", reason: `An advance was accepted on offer ${u.h.slice(0, 10)}…, which this agent never signed (tx ${u.tx}). Someone else holds the agent key.` });
    }
    const since = this.now() - 86_400;
    const recent = await this.d.store.query<{ p: string }>(
      `SELECT json_extract(args_json, '$.principal') AS p FROM ahead_events WHERE event = 'OfferAccepted' AND block_time >= ?`,
      [since],
    );
    const total = recent.reduce((t, r) => t + BigInt(r.p), 0n);
    if (total > this.d.dailyPrincipalLimit)
      out.push({
        key: `daily_principal:${Math.floor(this.now() / 86_400)}`,
        rule: "daily_principal",
        reason: `${fmt(total)} tUSD8 of principal accepted in the last 24 hours, above the watchdog's ${fmt(this.d.dailyPrincipalLimit)} tUSD8 limit.`,
      });
    return out;
  }

  /** One pass: read the session, apply the rules, and revoke the agent at most once per finding. */
  async check(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      if (this.d.chain) this.session = await this.d.chain.session().catch(() => this.session);
      this.lastCheckAt = this.now();
      if (!this.armed()) return;
      const found = await this.findings();
      if (found.length === 0) return;
      const done = new Set((await this.d.store.query<{ key: string }>(`SELECT key FROM watchdog_actions WHERE status != 'failed'`)).map((r) => r.key));
      const next = found.find((f) => !done.has(f.key));
      if (!next) return;
      const onChain = await this.d.agentOnChain();
      if (onChain.revoked) return; // already off: nothing to do, and nothing to record
      if (Date.now() - this.lastAttemptMs < (this.d.cooldownMs ?? 10 * 60_000)) return;
      this.lastAttemptMs = Date.now();
      this.d.log?.warn({ rule: next.rule, reason: next.reason }, "watchdog: revoking the agent");
      await this.act(next.key, "revoke", next.rule, next.reason);
    } catch (err) {
      this.d.log?.error({ err: (err as Error).message }, "watchdog check failed");
    } finally {
      this.running = false;
    }
  }

  /** Revoke through the session, recording the attempt first so a crash mid-send never acts twice. */
  async act(key: string, kind: "revoke" | "drill", rule: WatchdogRule | "drill", reason: string): Promise<Hex> {
    if (!this.d.chain) throw new Error("watchdog has no session key");
    await this.d.store.batch([
      {
        sql: `INSERT INTO watchdog_actions (key, created_at, kind, rule, reason, status) VALUES (?, ?, ?, ?, ?, 'sending')
              ON CONFLICT(key) DO UPDATE SET created_at = excluded.created_at, status = 'sending', error = NULL`,
        params: [key, this.now(), kind, rule, reason],
      },
    ]);
    try {
      const tx = await this.d.chain.callThroughSession("revokeAgent");
      await this.d.store.batch([{ sql: `UPDATE watchdog_actions SET status = 'sent', tx_hash = ? WHERE key = ?`, params: [tx, key] }]);
      return tx;
    } catch (err) {
      await this.d.store.batch([{ sql: `UPDATE watchdog_actions SET status = 'failed', error = ? WHERE key = ?`, params: [(err as Error).message.slice(0, 300), key] }]);
      throw err;
    }
  }

  armed(): boolean {
    const s = this.session;
    return Boolean(this.d.chain && s && !s.revoked && s.validUntil > this.now() && s.owner.toLowerCase() === s.account.toLowerCase());
  }

  async status(): Promise<WatchdogStatus> {
    const actions = await this.d.store.query<{
      key: string; created_at: number; kind: "revoke" | "drill"; rule: WatchdogRule | "drill"; reason: string; tx_hash: string | null; status: WatchdogAction["status"]; error: string | null;
    }>(`SELECT key, created_at, kind, rule, reason, tx_hash, status, error FROM watchdog_actions ORDER BY created_at DESC LIMIT 20`);
    const [from] = await this.d.store.query<{ value: string }>(`SELECT value FROM watchdog_state WHERE key = 'watch_from'`);
    const s = this.session;
    return {
      armed: this.armed(),
      session: s ? { ...s, deposit: s.deposit.toString(), selectorNames: s.selectors.map((x) => SELECTOR_NAMES[x.toLowerCase()] ?? x) } : null,
      rules: [
        { rule: "unknown_offer", description: "An advance accepted on an offer this agent never signed: someone else holds the agent key." },
        { rule: "daily_principal", description: `More than ${fmt(this.d.dailyPrincipalLimit)} tUSD8 of principal accepted in 24 hours.` },
      ],
      dailyPrincipalLimit: this.d.dailyPrincipalLimit.toString(),
      lastCheckAt: this.lastCheckAt,
      watchingFromBlock: from ? Number(from.value) : null,
      actions: actions.map((a) => ({ key: a.key, createdAt: a.created_at, kind: a.kind, rule: a.rule, reason: a.reason, txHash: a.tx_hash, status: a.status, error: a.error })),
    };
  }

  start(intervalMs = 30_000): void {
    void this.check();
    this.timer = setInterval(() => void this.check(), intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}

const fmt = (raw: bigint) => (Number(raw) / 1e6).toFixed(2);
