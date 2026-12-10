/** The simulator's headless suite, part 3: a random sweep must never break an invariant. Seeds 21 to 30 of 40. */
import { describe, expect, it } from "vitest";
import { sweep } from "./sweep";

describe("random sweep", () => {
  it("seeds 21 to 30: 30 random actions after a month of history break no invariant", async () => {
    for (let seed = 21; seed <= 30; seed++) {
      const { s, actions } = await sweep(seed);
      expect(s.violations, `seed ${seed}`).toEqual([]);
      expect(s.ran).toBe(actions.length);
    }
  }, 600_000);
});
