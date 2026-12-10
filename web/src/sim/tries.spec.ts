/**
 * The simulator's headless suite, part 2: every button on the page, and every follow-up button under an answer,
 * gives the answer it promises, with no invariant broken.
 */
import { describe, expect, it } from "vitest";
import { SimSession } from "./engine";
import { TRIES } from "./tries";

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
