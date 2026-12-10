/**
 * The simulator's headless suite, part 1: every scenario must meet every expected code and end state with no
 * invariant broken, and the same seed must give the same log. The page's buttons are in tries.spec.ts and the random
 * sweep in sweep-*.spec.ts: separate files, so they run side by side. Run them all with `make test-sim`.
 */
import { describe, expect, it } from "vitest";
import { SimSession, toJson } from "./engine";
import { SCENARIOS } from "./scenarios";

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
