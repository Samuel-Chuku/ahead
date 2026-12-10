import { describe, expect, it } from "vitest";
import { keccak256, numberToHex, type Address, type Hex } from "viem";
import type { SessionInfo, WatchdogChain } from "../src/watchdog/chain";
import { Watchdog } from "../src/watchdog/watchdog";
import { FakeChain, addr } from "./helpers/fakeChain";
import { rig } from "./helpers/setup";
import { M, at } from "./helpers/underwriter";

const ACCOUNT = addr(0xacc);
const AGENT = addr(0xa9e);
const SPH = 3600;

function fakeChain(o: { validUntil?: number; owner?: Address; revoked?: boolean; fail?: boolean } = {}) {
  const calls: string[] = [];
  const chain: WatchdogChain = {
    async session(): Promise<SessionInfo> {
      return {
        account: ACCOUNT, owner: o.owner ?? ACCOUNT, root: addr(0x1), key: addr(0xd06), target: addr(0x9001),
        selectors: ["0x7961803e", "0x8456cb59"], validAfter: 0, validUntil: o.validUntil ?? 4_000_000_000, revoked: o.revoked ?? false, deposit: 10n ** 16n,
      };
    },
    async callThroughSession(fn) {
      calls.push(fn);
      if (o.fail) throw new Error("EntryPoint refused the operation: AA21 didn't pay prefund");
      return `0x${"ab".repeat(32)}` as Hex;
    },
    async simulate() {
      return { accepted: true, reason: null };
    },
  };
  return { chain, calls };
}

const offerHash = (n: number) => keccak256(numberToHex(n, { size: 32 }));
const accept = (c: FakeChain, block: bigint, n: number, principal: bigint) =>
  c.poolEvent(block, "OfferAccepted", {
    advanceId: BigInt(n), merchant: M, principal, fee: principal / 10n, holdbackBps: 1000, termEnd: BigInt(c.time(block) + 30 * 86_400), offerHash: offerHash(n),
  });

async function setup(o: Parameters<typeof fakeChain>[0] & { revokedOnChain?: boolean; limit?: bigint } = {}) {
  const c = new FakeChain(at(40) + 2n);
  c.secondsPerBlock = SPH;
  const r = rig({ chain: c });
  accept(c, at(30), 1, 300_000n); // before the watchdog starts: never judged by the unknown-offer rule
  await r.indexer.syncTo();
  const f = fakeChain(o);
  const w = new Watchdog({
    store: r.store,
    chain: f.chain,
    agentOnChain: async () => ({ agent: AGENT, revoked: o.revokedOnChain ?? false }),
    myAgent: AGENT,
    dailyPrincipalLimit: o.limit ?? 1_500_000n,
    now: () => c.time(c.head),
    cooldownMs: 0,
  });
  await w.check(); // starts watching from the current tip
  const later = async (fn: () => void) => {
    c.head += 8n;
    fn();
    await r.indexer.syncTo();
  };
  const signed = (n: number) =>
    r.store.batch([{
      sql: `INSERT INTO offers (offer_hash, merchant, principal, fee_bps, holdback_bps, term_days, nonce, expires_at, signature, decision_id, status, created_at)
            VALUES (?, ?, '300000', 900, 1500, 45, '1', 0, '0x', 1, 'accepted', 0)`,
      params: [offerHash(n), M.toLowerCase()],
    }]);
  return { c, r, w, f, later, signed };
}

describe("watchdog", () => {
  it("revokes the agent once when an advance is accepted on an offer this service never signed", async () => {
    const s = await setup();
    expect(s.f.calls).toEqual([]); // the advance from before it started watching is not judged
    await s.later(() => accept(s.c, s.c.head - 4n, 2, 300_000n));
    await s.w.check();
    await s.w.check();
    expect(s.f.calls).toEqual(["revokeAgent"]);
    const st = await s.w.status();
    expect(st.armed).toBe(true);
    expect(st.actions).toHaveLength(1);
    expect(st.actions[0]).toMatchObject({ kind: "revoke", rule: "unknown_offer", status: "sent", txHash: `0x${"ab".repeat(32)}` });
    expect(st.session?.selectorNames).toEqual(["revokeAgent()", "pause()"]);
  });

  it("leaves offers it signed alone", async () => {
    const s = await setup();
    await s.signed(2);
    await s.later(() => accept(s.c, s.c.head - 4n, 2, 300_000n));
    await s.w.check();
    expect(s.f.calls).toEqual([]);
  });

  it("revokes when principal accepted in 24 hours passes its limit, even on offers it signed", async () => {
    const s = await setup({ limit: 500_000n });
    await s.signed(2);
    await s.later(() => accept(s.c, s.c.head - 4n, 2, 300_000n)); // 0.3 now + 0.3 from day 30 is outside 24 h
    await s.w.check();
    expect(s.f.calls).toEqual([]);
    await s.signed(3);
    await s.later(() => accept(s.c, s.c.head - 4n, 3, 300_000n)); // 0.6 in 24 h > 0.5
    await s.w.check();
    expect(s.f.calls).toEqual(["revokeAgent"]);
    expect((await s.w.status()).actions[0]).toMatchObject({ rule: "daily_principal" });
  });

  it("does nothing while the agent is already off, or when its session is expired, revoked or not the owner's", async () => {
    for (const o of [{ revokedOnChain: true }, { validUntil: 1 }, { revoked: true }, { owner: addr(0x777) }]) {
      const s = await setup(o);
      await s.later(() => accept(s.c, s.c.head - 4n, 2, 300_000n));
      await s.w.check();
      expect(s.f.calls).toEqual([]);
    }
  });

  it("records a refused operation as failed, and tries again on the next pass", async () => {
    const s = await setup({ fail: true });
    await s.later(() => accept(s.c, s.c.head - 4n, 2, 300_000n));
    await s.w.check();
    expect((await s.w.status()).actions[0]).toMatchObject({ status: "failed", error: expect.stringContaining("AA21") });
    await s.w.check();
    expect(s.f.calls).toEqual(["revokeAgent", "revokeAgent"]);
  });
});
