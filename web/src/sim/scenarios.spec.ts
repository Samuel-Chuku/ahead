/**
 * The simulator's headless suite: every scenario must meet every expected code and end state with no invariant
 * broken; the same seed must give the same log; and a random sweep over many seeds must never break an invariant.
 * Runs under vitest from the agent package: pnpm --filter agent test:sim
 */
import { describe, expect, it } from "vitest";
import { SimSession, toJson, type Action } from "./engine";
import { SCENARIOS } from "./scenarios";
import { TRIES } from "./tries";
import { Rng, SHOP_KEYS } from "./world";

async function run(id: string, seed?: number) {
  const sc = SCENARIOS.find((s) => s.id === id)!;
  const s = await SimSession.start({ scenarioId: sc.id, seed: seed ?? sc.seed, actions: [...sc.actions] }, Infinity);
  return { s, sc, snap: await s.snapshot() };
}

describe("every scenario", () => {
  for (const sc of SCENARIOS) {
    it(`${sc.id}: expected codes, end state, invariants`, async () => {
      const { s, snap } = await run(sc.id);
      expect(s.violations).toEqual([]);
      const missed = s.events.filter((e) => e.expected && !e.expected.met).map((e) => `#${e.action} ${e.title}: wanted ${e.expected!.code}, got ${e.result.code}`);
      expect(missed).toEqual([]);
      expect(s.events.filter((e) => e.expected).length).toBe(sc.actions.filter((a) => a.expect !== undefined).length);
      expect(sc.end(snap).filter((c) => !c.ok)).toEqual([]);
    });
  }
});

describe("every button on the page", () => {
  for (const t of TRIES) {
    it(`${t.id}: answers ${t.expect}`, async () => {
      const s = await SimSession.start({ scenarioId: t.id, seed: 7, actions: t.actions }, Infinity);
      expect(s.violations).toEqual([]);
      expect(s.events[s.events.length - 1]!.result.code).toBe(t.expect);
      const snap = await s.snapshot();
      if (t.outcome === "repaid") expect(snap.shops.mama.advance.status).toBe(2);
      if (t.outcome === "writtenOff") expect(snap.shops.mama.advance.status).toBe(4);
    });
  }
});

describe("every follow-up button", () => {
  for (const t of TRIES)
    for (const fu of t.next ?? [])
      it(`${t.id} → ${fu.label}: answers ${fu.expect}`, async () => {
        const s = await SimSession.branch({ scenarioId: t.id, seed: 7, actions: t.actions }, fu.actions);
        expect(s.violations).toEqual([]);
        expect(s.events[s.events.length - 1]!.result.code).toBe(fu.expect);
      });

  it("a follow-up gives the same answer whatever was pressed before it (stolen key: normal offer, then revoke)", async () => {
    const t = TRIES.find((x) => x.id === "key-amount")!;
    const base = { scenarioId: t.id, seed: 7, actions: t.actions };
    const [inside, revoked] = t.next!;
    // Pressed in the order on the page: the first one opens an advance, which must not leak into the second.
    await SimSession.branch(base, inside!.actions);
    const s = await SimSession.branch(base, revoked!.actions);
    expect(s.events[s.events.length - 1]!.result.code).toBe("AgentIsRevoked");
  });
});

describe("reproducibility", () => {
  it("the same seed gives the same event log, byte for byte", async () => {
    const a = await run("two-months");
    const b = await run("two-months");
    expect(toJson(a.s.events)).toBe(toJson(b.s.events));
    expect(toJson(a.snap)).toBe(toJson(b.snap));
  });

  it("a different seed gives different sales but the same verdict", async () => {
    const a = await run("tier-a-repaid", 1);
    const b = await run("tier-a-repaid", 2);
    expect(toJson(a.snap)).not.toBe(toJson(b.snap));
    expect(a.s.events.filter((e) => e.expected && !e.expected.met)).toEqual([]);
    expect(b.s.events.filter((e) => e.expected && !e.expected.met)).toEqual([]);
  });

  it("stepping one action at a time equals running straight through", async () => {
    const sc = SCENARIOS.find((s) => s.id === "revoke")!;
    const whole = await SimSession.start({ scenarioId: sc.id, seed: 9, actions: [...sc.actions] }, Infinity);
    const stepped = await SimSession.start({ scenarioId: sc.id, seed: 9, actions: [...sc.actions] }, 0);
    while (stepped.ran < sc.actions.length) await stepped.step();
    expect(toJson(stepped.events)).toBe(toJson(whole.events));
  });
});

/** Random actions any actor might take, valid or not. */
function randomAction(r: Rng): Action {
  const shop = SHOP_KEYS[r.int(3)]!;
  const pick = r.int(14);
  const amt = BigInt(1 + r.int(200)) * 5_000n;
  switch (pick) {
    case 0: return { kind: "advance", hours: 1 + r.int(72) };
    case 1: return { kind: "market", days: 1 + r.int(5), shops: { [shop]: { perDay: 1 + r.int(4), amount: amt, washPerDay: r.int(2) } } };
    case 2: case 3: return { kind: "request", shop };
    case 4: case 5: return { kind: "accept", shop };
    case 6: return { kind: "prepay", shop, amount: r.int(2) ? undefined : amt };
    case 7: return { kind: "deposit", lender: r.int(2) ? "lender1" : "lender2", amount: amt };
    case 8: return { kind: "withdraw", lender: r.int(2) ? "lender1" : "lender2", shares: amt };
    case 9: return { kind: "owner", op: (["revokeAgent", "setAgent", "pause", "unpause"] as const)[r.int(4)]!, as: r.int(4) ? "owner" : "attacker" };
    case 10: return { kind: "markDelinquent", shop };
    case 11: return { kind: "writeOff", shop };
    case 12: return { kind: "craft", shop, signer: r.int(2) ? "agent" : "attacker", terms: { principal: amt * BigInt(1 + r.int(20)) } };
    default: return { kind: "sale", shop, amount: amt };
  }
}

describe("random sweep", () => {
  it("40 seeds × 30 random actions after a month of history break no invariant", async () => {
    const history = SCENARIOS[0]!.actions.slice(0, 2);
    for (let seed = 1; seed <= 40; seed++) {
      const r = new Rng(seed * 7919);
      const actions = [...history, ...Array.from({ length: 30 }, () => randomAction(r))];
      const s = await SimSession.start({ scenarioId: "sweep", seed, actions }, Infinity);
      expect(s.violations, `seed ${seed}`).toEqual([]);
      expect(s.ran).toBe(actions.length);
    }
  }, 600_000);
});
