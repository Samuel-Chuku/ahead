/** The random sweep the headless suite runs (sweep-*.spec.ts). Not used by the page. */
import { SimSession, type Action } from "./engine";
import { SCENARIOS } from "./scenarios";
import { Rng, SHOP_KEYS } from "./world";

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

/** A month of history, then 30 random actions, for one seed. Returns the session to check for broken invariants. */
export async function sweep(seed: number) {
  const history = SCENARIOS[0]!.actions.slice(0, 2);
  const r = new Rng(seed * 7919);
  const actions = [...history, ...Array.from({ length: 30 }, () => randomAction(r))];
  const s = await SimSession.start({ scenarioId: "sweep", seed, actions }, Infinity);
  return { s, actions };
}
