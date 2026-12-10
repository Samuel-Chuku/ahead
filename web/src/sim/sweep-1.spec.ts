/** The simulator's headless suite, part 3: a random sweep must never break an invariant. Seeds 1 to 10 of 40. */
import { describe, expect, it } from "vitest";
import { sweep } from "./sweep";

describe("random sweep", () => {
  it("seeds 1 to 10: 30 random actions after a month of history break no invariant", async () => {
    for (let seed = 1; seed <= 10; seed++) {
      const { s, actions } = await sweep(seed);
      expect(s.violations, `seed ${seed}`).toEqual([]);
      expect(s.ran).toBe(actions.length);
    }
  }, 600_000);
});
