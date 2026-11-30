import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BreakerOpenError, RpcClient, TimeoutError, type ChainReader } from "../src/rpc/client";
import { Indexer, aheadStreams } from "../src/indexer/sync";
import { SqliteStore } from "../src/store/sqlite";
import { DEP } from "./helpers/fakeChain";

/** A reader whose getBlockNumber is whatever the test says. */
function reader(getBlockNumber: (signal: AbortSignal) => Promise<bigint>): ChainReader & { calls: number } {
  const r = {
    calls: 0,
    getBlockNumber: (s: AbortSignal) => {
      r.calls++;
      return getBlockNumber(s);
    },
    getLogs: async () => [],
    getBlocks: async () => [],
  };
  return r;
}
const never = () => new Promise<bigint>(() => {});
const fail = async (): Promise<bigint> => {
  throw new Error("ECONNRESET");
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Timeout", () => {
  it("an RPC call that never responds fails within 10 s", async () => {
    let aborted = false;
    const r = reader((s) => {
      s.addEventListener("abort", () => (aborted = true));
      return never();
    });
    const rpc = new RpcClient(r, { retries: 0 });
    const p = rpc.getBlockNumber();
    const settled = vi.fn();
    p.then(settled, settled);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(p).rejects.toBeInstanceOf(TimeoutError);
    expect(aborted).toBe(true);
  });

  it("with retries on, each attempt is cut at 10 s and retried after 1, 2 and 4 s of backoff", async () => {
    const startTimes: number[] = [];
    const t0 = Date.now();
    const r = reader(() => {
      startTimes.push(Date.now() - t0);
      return never();
    });
    const rpc = new RpcClient(r, { breakerFailures: 100 });
    const p = rpc.getBlockNumber();
    p.catch(() => {});
    await vi.advanceTimersByTimeAsync(10_000 + 1_000 + 10_000 + 2_000 + 10_000 + 4_000 + 9_999);
    expect(startTimes).toEqual([0, 11_000, 23_000, 37_000]);
    const settled = vi.fn();
    p.then(settled, settled);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(p).rejects.toBeInstanceOf(TimeoutError);
    expect(r.calls).toBe(4);
  });
});

describe("Retry and breaker", () => {
  it("5 failures in a row open the breaker; ticks skip while it's open; after the cool-down a single probe goes through", async () => {
    const r = reader(fail);
    const rpc = new RpcClient(r);
    // Call 1: 4 attempts (1 + 3 retries), all fail.
    const c1 = rpc.getBlockNumber();
    c1.catch(() => {});
    await vi.advanceTimersByTimeAsync(1_000 + 2_000 + 4_000);
    await expect(c1).rejects.toThrow("ECONNRESET");
    expect(r.calls).toBe(4);
    expect(rpc.breaker.state).toBe("closed");
    // Call 2: the 5th failure opens the breaker; the retry is refused without touching the RPC.
    const c2 = rpc.getBlockNumber();
    c2.catch(() => {});
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(c2).rejects.toBeInstanceOf(BreakerOpenError);
    expect(r.calls).toBe(5);
    expect(rpc.breaker.isOpen()).toBe(true);

    // Ticks skip while open, and make no RPC call.
    const indexer = new Indexer(rpc, new SqliteStore(":memory:"), aheadStreams(DEP, 0));
    const t = await indexer.tick();
    expect(t.skipped).toBe(true);
    expect(r.calls).toBe(5);
    expect(indexer.health().status).toBe("rpc_down");

    // After the 30 s cool-down, exactly one probe goes out; a concurrent call is refused.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(rpc.breaker.isOpen()).toBe(false);
    let release!: (v: bigint) => void;
    r.getBlockNumber = () => {
      r.calls++;
      return new Promise<bigint>((res) => (release = res));
    };
    const probe = rpc.getBlockNumber();
    await vi.advanceTimersByTimeAsync(0);
    const concurrent = rpc.getBlockNumber();
    concurrent.catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    await expect(concurrent).rejects.toBeInstanceOf(BreakerOpenError);
    expect(r.calls).toBe(6);
    release(42n);
    await expect(probe).resolves.toBe(42n);
    expect(rpc.breaker.state).toBe("closed");
  });

  it("a failed probe re-opens the breaker for another cool-down", async () => {
    const r = reader(fail);
    const rpc = new RpcClient(r, { retries: 0 });
    for (let i = 0; i < 5; i++) await rpc.getBlockNumber().catch(() => {});
    expect(rpc.breaker.isOpen()).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(rpc.getBlockNumber()).rejects.toThrow("ECONNRESET");
    expect(r.calls).toBe(6);
    expect(rpc.breaker.isOpen()).toBe(true);
    await expect(rpc.getBlockNumber()).rejects.toBeInstanceOf(BreakerOpenError);
    expect(r.calls).toBe(6);
  });
});

describe("Rate limit", () => {
  it("concurrency never exceeds 5, and no more than 10 calls start in any second", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const starts: number[] = [];
    const r = reader(async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      starts.push(Date.now());
      await new Promise((res) => setTimeout(res, 300));
      inFlight--;
      return 1n;
    });
    const rpc = new RpcClient(r);
    const all = Promise.all(Array.from({ length: 40 }, () => rpc.getBlockNumber()));
    await vi.advanceTimersByTimeAsync(10_000);
    await all;
    expect(r.calls).toBe(40);
    expect(maxInFlight).toBe(5);
    expect(rpc.limiter.maxActive).toBe(5);
    for (const s of starts) expect(starts.filter((x) => x >= s && x < s + 1000).length).toBeLessThanOrEqual(10);
  });
});
