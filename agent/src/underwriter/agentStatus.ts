import type { Address } from "viem";
import type { Logger } from "../log";
import type { AgentOnChain, PoolReader } from "./chain";

/**
 * Whether this service may sign offers (design doc Section 18, item 8). Offers are refused unless the
 * status is ok or expiring. `missing` means no AGENT_PRIVATE_KEY is configured; `unknown` means the
 * on-chain check has not succeeded yet.
 */
export type AgentStatus = "ok" | "expiring" | "expired" | "revoked" | "mismatch" | "missing" | "unknown";

/** Warn on /health from 24 h before expiry. */
export const EXPIRING_WITHIN_S = 24 * 3600;

export function agentStatusOf(me: Address | undefined, onChain: AgentOnChain | undefined, nowSeconds: number): AgentStatus {
  if (!me) return "missing";
  if (!onChain) return "unknown";
  if (onChain.agent.toLowerCase() !== me.toLowerCase()) return "mismatch";
  if (onChain.revoked) return "revoked";
  if (onChain.expiry <= nowSeconds) return "expired";
  if (onChain.expiry - nowSeconds <= EXPIRING_WITHIN_S) return "expiring";
  return "ok";
}

export const canSign = (s: AgentStatus) => s === "ok" || s === "expiring";

/** Re-reads the pool's agent settings at startup and every 60 s. A failed read keeps the last known value. */
export class AgentMonitor {
  private onChain: AgentOnChain | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly reader: Pick<PoolReader, "agentOnChain">,
    readonly me: Address | undefined,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
    private readonly log?: Logger,
  ) {}

  async refresh(): Promise<AgentStatus> {
    if (!this.me) return "missing";
    try {
      this.onChain = await this.reader.agentOnChain();
    } catch (err) {
      this.log?.warn({ err: (err as Error).message }, "agent check failed; keeping last known state");
    }
    return this.status();
  }

  status(): AgentStatus {
    return agentStatusOf(this.me, this.onChain, this.now());
  }

  start(intervalMs = 60_000): void {
    void this.refresh().then((s) => this.log?.info({ agent: this.me ?? null, status: s }, "agent check"));
    this.timer = setInterval(() => void this.refresh(), intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
