/** What the page needs from a session, as plain data that crosses the worker boundary. */
import type { DecisionRecord, SimEvent, SimSession, Snapshot, Violation } from "./engine";
import type { ShopKey } from "./world";

export interface OfferView {
  id: number;
  shop: ShopKey;
  signer: "agent" | "attacker";
  principal: bigint;
  feeBps: number;
  holdbackBps: number;
  termDays: number;
  expiresAt: number;
  tampered: boolean;
  fromAgent: boolean;
}

export interface SimView {
  id: string;
  scenarioId: string;
  seed: number;
  ran: number;
  total: number;
  halted: boolean;
  events: SimEvent[];
  snapshot: Snapshot;
  invariants: { id: string; label: string; detail: string; ok: boolean; at?: number }[];
  violations: Violation[];
  offers: OfferView[];
  decisions: DecisionRecord[];
  addresses: { pool: string; checkout: string; token: string; agent: string; owner: string; attacker: string };
}

export async function viewOf(s: SimSession): Promise<SimView> {
  const a = s.addresses;
  return {
    id: s.id,
    scenarioId: s.data.scenarioId,
    seed: s.data.seed,
    ran: s.ran,
    total: s.data.actions.length,
    halted: s.halted,
    events: s.events,
    snapshot: await s.snapshot(),
    invariants: s.invariantStatus(),
    violations: s.violations,
    offers: s.offers.map((o) => ({
      id: o.id,
      shop: o.shop,
      signer: o.signer,
      principal: o.principal,
      feeBps: o.feeBps,
      holdbackBps: o.holdbackBps,
      termDays: o.termDays,
      expiresAt: Number(o.expiresAt),
      tampered: !!o.tampered,
      fromAgent: !!o.decision,
    })),
    decisions: s.decisions,
    addresses: { pool: a.pool, checkout: a.checkout, token: a.token, agent: a.cast.agent.address, owner: a.cast.owner.address, attacker: a.cast.attacker.address },
  };
}
