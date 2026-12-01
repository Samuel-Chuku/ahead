import { describe, expect, it } from "vitest";
import { createApp } from "../src/server";
import { FakeChain } from "./helpers/fakeChain";
import { rig } from "./helpers/setup";

async function health(r: ReturnType<typeof rig>) {
  const res = await createApp(r.indexer).request("/health");
  expect(res.status).toBe(200);
  return res.json() as Promise<{ safeHead: number; cursors: Record<string, number>; lag: number; status: string; agent: string }>;
}

describe("Lag and health", () => {
  it("reports ok when lag <= 30 and stale when lag > 30", async () => {
    const chain = new FakeChain(2002n);
    const r = rig({ chain });
    await r.indexer.syncTo();
    expect(await health(r)).toEqual({ safeHead: 2000, cursors: { ahead: 2000, tusd8: 2000 }, lag: 0, status: "ok", agent: "missing" });

    // The chain moves 30 blocks while the indexer is not allowed to catch up.
    chain.head = 2032n;
    const r2 = rig({ chain, sync: { maxChunksPerTick: 1, maxBlockRange: 1 } });
    await r2.indexer.syncTo(2000n);
    expect(await health(r2)).toMatchObject({ safeHead: 2030, lag: 30, status: "ok" });
    chain.head = 2034n; // lag goes to 31 after the next tick (which advances 1 block per stream)
    await r2.indexer.tick();
    const h = await health(r2);
    expect(h.lag).toBe(31);
    expect(h.status).toBe("stale");
  });

  it("lag is measured from the slower stream", async () => {
    const chain = new FakeChain(1100n);
    const r = rig({ chain, sync: { maxChunksPerTick: 1, maxBlockRange: 100 } });
    await r.indexer.tick(); // ahead: 1000..1099 -> caught up; tusd8: 500..599
    const h = await health(r);
    expect(h.cursors).toEqual({ ahead: 1098, tusd8: 599 });
    expect(h.lag).toBe(1098 - 599);
    expect(h.status).toBe("stale");
  });

  it("reports rpc_down while the breaker is open", async () => {
    const chain = new FakeChain(2002n);
    const r = rig({ chain, rpc: { retries: 0 } });
    await r.indexer.syncTo();
    chain.getBlockNumber = async () => {
      throw new Error("down");
    };
    for (let i = 0; i < 5; i++) await r.indexer.tick().catch(() => {});
    expect(r.rpc.breaker.isOpen()).toBe(true);
    expect((await health(r)).status).toBe("rpc_down");
  });

  it("reports stale before the first successful tick", async () => {
    const r = rig();
    expect(await health(r)).toEqual({ safeHead: null, cursors: {}, lag: null, status: "stale", agent: "missing" });
  });
});
