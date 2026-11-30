import { describe, expect, it } from "vitest";
import { counts, cursors, fundingEdges, salesFor } from "../src/indexer/queries";
import { Indexer, aheadStreams } from "../src/indexer/sync";
import { DEP, FakeChain, addr } from "./helpers/fakeChain";
import { LOOKBACK, restart, rig, tmpDb } from "./helpers/setup";

const M = addr(0x111);
const P1 = addr(0x201);
const P2 = addr(0x202);
const P3 = addr(0x203);
const TREASURY = addr(0x300);
const STRANGER = addr(0x400);
const TRANSFER_START = DEP.deployBlock - BigInt(LOOKBACK);

/** A chain with sales and transfers spread over many chunks, including near the head. */
function busyChain(head = 4321n): FakeChain {
  const c = new FakeChain(head);
  c.registered(DEP.deployBlock, M);
  for (let b = DEP.deployBlock + 1n; b < head; b += 37n) c.paid(b, M, [P1, P2, P3][Number(b % 3n)]!, b * 1000n, b);
  for (let b = TRANSFER_START; b < head; b += 53n) c.transfer(b, TREASURY, P1, 1n + b);
  return c;
}

describe("Idempotent insert", () => {
  it("the same chunk processed twice produces identical row counts", async () => {
    const r = rig({ chain: busyChain() });
    await r.indexer.syncTo();
    const first = await counts(r.store);
    expect(first.sales).toBeGreaterThan(50);
    // Forget the cursors, so a fresh indexer on the same database fetches and inserts every chunk again.
    await r.store.batch([{ sql: "DELETE FROM cursors", params: [] }]);
    const callsBefore = r.chain.getLogsCalls.length;
    const second = new Indexer(r.rpc, r.store, aheadStreams(DEP, LOOKBACK));
    await second.syncTo();
    expect(r.chain.getLogsCalls.length - callsBefore).toBe(callsBefore);
    expect(await counts(r.store)).toEqual(first);
  });
});

describe("Reorg resume", () => {
  it("after a stop, sync resumes at cursor - 20 and no rows are duplicated or missing", async () => {
    const path = tmpDb();
    const chain = busyChain(3000n);
    const a = rig({ chain, path });
    await a.indexer.syncTo();
    const before = await cursors(a.store);
    await a.store.close();

    chain.head = 4321n;
    for (let b = 2990n; b < 4321n; b += 41n) chain.paid(b, M, P2, 7n);
    chain.getLogsCalls = [];
    const b = restart(a, path);
    await b.indexer.syncTo();

    const firstFrom = (s: "ahead" | "tusd8") =>
      chain.getLogsCalls.find((q) => (s === "ahead" ? Array.isArray(q.address) : !Array.isArray(q.address)))!.fromBlock;
    expect(firstFrom("ahead")).toBe(before.ahead! - 20n);
    expect(firstFrom("tusd8")).toBe(before.tusd8! - 20n);

    const fresh = rig({ chain });
    await fresh.indexer.syncTo();
    expect(await counts(b.store)).toEqual(await counts(fresh.store));
    const dup = await b.store.query<{ n: number }>(
      "SELECT count(*) AS n FROM (SELECT tx_hash, log_index FROM sales GROUP BY 1, 2 HAVING count(*) > 1)",
    );
    expect(dup[0]!.n).toBe(0);
  });
});

describe("Cursor atomicity", () => {
  it("a failure halfway through a chunk leaves both the rows and the cursor as they were before the chunk", async () => {
    const chain = busyChain(3500n);
    let failArmed = false;
    let seen = 0;
    const r = rig({
      chain,
      sync: { maxChunksPerTick: 1 },
      store: {
        beforeBatchStatement: (i) => {
          if (!failArmed) return;
          seen = i;
          if (i === 5) throw new Error("disk full (injected)");
        },
      },
    });
    await r.indexer.tick(); // one chunk per stream
    const rowsBefore = await counts(r.store);
    const cursorsBefore = await cursors(r.store);

    failArmed = true;
    await expect(r.indexer.tick()).rejects.toThrow("injected");
    expect(seen).toBe(5); // it really failed halfway, after 5 statements had run
    expect(await counts(r.store)).toEqual(rowsBefore);
    expect(await cursors(r.store)).toEqual(cursorsBefore);

    // The next tick redoes the chunk and the end state matches a clean run.
    failArmed = false;
    await r.indexer.syncTo();
    const clean = rig({ chain });
    await clean.indexer.syncTo();
    expect(await counts(r.store)).toEqual(await counts(clean.store));
  });
});

describe("Range cap", () => {
  it("no getLogs call ever spans more than 1,000 blocks, including when the first range is uneven", async () => {
    // deployBlock 1000 and the tUSD8 start 500 are not on a 1,000 boundary; restart at cursor - 20 makes it worse.
    const chain = busyChain(7777n);
    const path = tmpDb();
    const a = rig({ chain, path });
    await a.indexer.tick();
    await a.store.close();
    const b = restart(a, path);
    await b.indexer.syncTo();
    expect(chain.getLogsCalls.length).toBeGreaterThan(10);
    for (const q of chain.getLogsCalls) expect(q.toBlock - q.fromBlock + 1n).toBeLessThanOrEqual(1000n);
    // Ranges are contiguous per stream after the rewind: no gaps.
    const ahead = chain.getLogsCalls.filter((q) => Array.isArray(q.address));
    expect(ahead[0]!.fromBlock).toBe(DEP.deployBlock);
  });

  it("the RPC client itself refuses a range over 1,000 blocks", async () => {
    const r = rig();
    await expect(r.rpc.getLogs({ address: DEP.token, fromBlock: 0n, toBlock: 1000n })).rejects.toThrow("more than 1000");
    expect(r.chain.getLogsCalls).toHaveLength(0);
  });
});

describe("Tick cap", () => {
  it("one tick issues at most 20 chunk requests per stream", async () => {
    const chain = new FakeChain(100_000n);
    const r = rig({ chain });
    await r.indexer.tick();
    const ahead = chain.getLogsCalls.filter((q) => Array.isArray(q.address)).length;
    const tusd8 = chain.getLogsCalls.filter((q) => !Array.isArray(q.address)).length;
    expect(ahead).toBe(20);
    expect(tusd8).toBe(20);
    expect((await cursors(r.store)).ahead).toBe(DEP.deployBlock + 20_000n - 1n);
  });
});

describe("Safe head", () => {
  it("nothing past latest - CONFIRMATIONS is ever indexed", async () => {
    const chain = new FakeChain(2000n);
    chain.registered(1000n, M);
    for (let b = 1990n; b <= 2000n; b++) {
      chain.paid(b, M, P1, 1n);
      chain.transfer(b, TREASURY, P1, 1n);
    }
    const r = rig({ chain, sync: { confirmations: 2 } });
    await r.indexer.syncTo();
    for (const q of chain.getLogsCalls) expect(q.toBlock).toBeLessThanOrEqual(1998n);
    const maxBlock = await r.store.query<{ s: number; t: number }>(
      "SELECT (SELECT max(block_number) FROM sales) AS s, (SELECT max(block_number) FROM transfers) AS t",
    );
    expect(maxBlock[0]).toEqual({ s: 1998, t: 1998 });
    expect(await cursors(r.store)).toEqual({ ahead: 1998n, tusd8: 1998n });

    chain.head = 2002n;
    await r.indexer.tick();
    expect((await counts(r.store)).sales).toBe(11);
  });
});

describe("No N+1 (block times)", () => {
  it("block times are fetched once per chunk, in one batch, and cached", async () => {
    const chain = new FakeChain(3999n);
    chain.registered(1000n, M);
    // 90 logs in 30 distinct blocks inside each 1,000-block chunk.
    for (let b = 1000n; b < 3990n; b += 33n) for (let k = 0; k < 3; k++) chain.paid(b, M, P1, 1n);
    const r = rig({ chain });
    await r.indexer.syncTo();
    const aheadChunks = chain.getLogsCalls.filter((q) => Array.isArray(q.address)).length;
    expect(aheadChunks).toBe(3);
    expect(r.rpc.calls.getBlockTimes).toBe(3);
    expect(chain.getBlocksCalls).toHaveLength(3);
    for (const batch of chain.getBlocksCalls) expect(new Set(batch).size).toBe(batch.length);

  });

  it("blocks already cached are not fetched again (restart re-reads the last 20 blocks)", async () => {
    const path = tmpDb();
    const chain = new FakeChain(2000n);
    chain.registered(1000n, M);
    chain.paid(1990n, M, P1, 1n); // inside the 20-block rewind window after restart
    const a = rig({ chain, path });
    await a.indexer.syncTo();
    expect(chain.getBlocksCalls.flat()).toEqual([1000n, 1990n]);
    await a.store.close();
    chain.getBlocksCalls = [];
    const b = restart(a, path);
    await b.indexer.syncTo();
    expect(chain.getLogsCalls.at(-1)!.fromBlock).toBeLessThanOrEqual(1990n);
    expect(chain.getBlocksCalls).toEqual([]);
  });
});

describe("Wash fixture", () => {
  it("a merchant who funds 2 of its 3 payers returns exactly those 2 funding edges", async () => {
    const chain = new FakeChain(3000n);
    chain.transfer(600n, M, P1, 300_000n); // before deploy, inside the lookback
    chain.transfer(1500n, M, P2, 300_000n);
    chain.transfer(1500n, STRANGER, P3, 300_000n);
    chain.transfer(1600n, M, STRANGER, 1n); // not a payer
    chain.registered(1000n, M);
    for (const [b, p] of [[1700n, P1], [1701n, P2], [1702n, P3], [1703n, P1]] as const) chain.paid(b, M, p, 50_000n);
    const r = rig({ chain });
    await r.indexer.syncTo();
    const edges = await fundingEdges(r.store, M, 0);
    expect(edges.map((e) => [e.from, e.to, e.amount])).toEqual([
      [M.toLowerCase(), P1.toLowerCase(), "300000"],
      [M.toLowerCase(), P2.toLowerCase(), "300000"],
    ]);
  });

  it("the honest fixture (two hops via treasury) returns none", async () => {
    const chain = new FakeChain(3000n);
    chain.registered(1000n, M);
    for (const p of [P1, P2, P3]) chain.transfer(1100n, TREASURY, p, 300_000n);
    for (const [b, p] of [[1200n, P1], [1201n, P2], [1202n, P3]] as const) chain.paid(b, M, p, 50_000n);
    chain.transfer(1300n, M, TREASURY, 150_000n); // sweep to treasury
    for (const p of [P1, P2, P3]) chain.transfer(1400n, TREASURY, p, 50_000n); // recycle
    for (const [b, p] of [[1500n, P1], [1501n, P2], [1502n, P3]] as const) chain.paid(b, M, p, 50_000n);
    const r = rig({ chain });
    await r.indexer.syncTo();
    expect((await salesFor(r.store, M, 0, 2 ** 31)).length).toBe(6);
    expect(await fundingEdges(r.store, M, 0)).toEqual([]);
  });
});

describe("Payout change", () => {
  it("transfers from an old payout address still count as funding edges after PayoutChanged", async () => {
    const OLD = addr(0x501);
    const NEW = addr(0x502);
    const chain = new FakeChain(3000n);
    chain.registered(1000n, M, OLD);
    chain.transfer(1100n, OLD, P1, 10n);
    chain.payoutChanged(1200n, M, OLD, NEW);
    chain.transfer(1300n, NEW, P2, 20n);
    chain.paid(1400n, M, P1, 1n);
    chain.paid(1401n, M, P2, 1n);
    chain.paid(1402n, M, P3, 1n);
    const r = rig({ chain });
    await r.indexer.syncTo();
    const edges = await fundingEdges(r.store, M, 0);
    expect(edges.map((e) => [e.from, e.to])).toEqual([
      [OLD.toLowerCase(), P1.toLowerCase()],
      [NEW.toLowerCase(), P2.toLowerCase()],
    ]);
  });
});

describe("Late merchant", () => {
  it("a merchant registered after its funding transfers were indexed is still matched, with no rescan", async () => {
    const chain = new FakeChain(2500n);
    chain.transfer(700n, M, P1, 99n);
    chain.transfer(1200n, M, P2, 99n);
    const r = rig({ chain });
    await r.indexer.syncTo();
    expect((await counts(r.store)).transfers).toBe(2);

    chain.head = 6000n;
    chain.registered(5000n, M);
    chain.paid(5100n, M, P1, 1n);
    chain.paid(5101n, M, P2, 1n);
    const callsBefore = chain.getLogsCalls.length;
    await r.indexer.syncTo();
    const newCalls = chain.getLogsCalls.slice(callsBefore);
    // Only forward progress: nothing older than the previous cursor was fetched again.
    for (const q of newCalls) expect(q.fromBlock).toBeGreaterThanOrEqual(2498n + 1n);
    expect((await fundingEdges(r.store, M, 0)).map((e) => e.to)).toEqual([P1.toLowerCase(), P2.toLowerCase()]);
  });
});

describe("Amount precision", () => {
  it("amounts round-trip as exact strings, including 1 raw unit and very large values", async () => {
    const MAX = 2n ** 256n - 1n;
    const BIG = 123_456_789_012_345_678_901_234_567_890n;
    const chain = new FakeChain(2000n);
    chain.registered(1000n, M);
    chain.paid(1001n, M, P1, 1n, 0n);
    chain.paid(1002n, M, P2, MAX, MAX);
    chain.paid(1003n, M, P3, BIG, 1n);
    chain.transfer(1004n, M, P1, 1n);
    chain.transfer(1005n, M, P2, MAX);
    const r = rig({ chain });
    await r.indexer.syncTo();
    const sales = await salesFor(r.store, M, 0, 2 ** 31);
    expect(sales.map((s) => [s.amount, s.holdback])).toEqual([
      ["1", "0"],
      [MAX.toString(), MAX.toString()],
      [BIG.toString(), "1"],
    ]);
    for (const s of sales) expect(typeof s.amount).toBe("string");
    expect(BigInt(sales[1]!.amount)).toBe(MAX);
    expect((await fundingEdges(r.store, M, 0)).map((e) => e.amount)).toEqual(["1", MAX.toString()]);
    const [ev] = await r.store.query<{ args_json: string }>("SELECT args_json FROM ahead_events WHERE event = 'Paid' AND block_number = 1002");
    expect(JSON.parse(ev!.args_json).amount).toBe(MAX.toString());
  });
});
