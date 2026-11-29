import type { Logger } from "../log";
import type { LogQuery, RawLog, RpcClient } from "../rpc/client";
import type { Statement, Store } from "../store/Store";
import type { Deployment } from "../config";
import {
  aheadLogStatements,
  blockStatement,
  cursorStatement,
  TRANSFER_TOPIC,
  transferLogStatements,
} from "./decode";
import { cursors as readCursors, knownBlockTimes, lag as lagOf } from "./queries";

/** One log source with its own cursor. */
export interface StreamSpec {
  name: string;
  /** First block this stream indexes. */
  startBlock: bigint;
  query(fromBlock: bigint, toBlock: bigint): LogQuery;
  statements(log: RawLog, blockTime: number): Statement[];
}

export interface SyncOptions {
  confirmations: number;
  maxBlockRange: number;
  maxChunksPerTick: number;
  reorgMargin: number;
  maxLag: number;
  tickMs: number;
}

export const defaultSyncOptions: SyncOptions = {
  confirmations: 2,
  maxBlockRange: 1000,
  maxChunksPerTick: 20,
  reorgMargin: 20,
  maxLag: 30,
  tickMs: 5000,
};

/** The two streams (D4): every checkout and pool log, and every tUSD8 Transfer from the lookback block. */
export function aheadStreams(deployment: Deployment, transferLookbackBlocks: number): StreamSpec[] {
  const contracts = { checkout: deployment.checkout, pool: deployment.pool };
  const lookback = BigInt(transferLookbackBlocks);
  return [
    {
      name: "ahead",
      startBlock: deployment.deployBlock,
      query: (fromBlock, toBlock) => ({ address: [deployment.checkout, deployment.pool], fromBlock, toBlock }),
      statements: (log, t) => aheadLogStatements(log, t, contracts),
    },
    {
      name: "tusd8",
      startBlock: deployment.deployBlock > lookback ? deployment.deployBlock - lookback : 0n,
      query: (fromBlock, toBlock) => ({ address: deployment.token, fromBlock, toBlock, topic0: [TRANSFER_TOPIC] }),
      statements: (log, t) => transferLogStatements(log, t),
    },
  ];
}

export type HealthStatus = "ok" | "stale" | "rpc_down";

export interface Health {
  safeHead: number | null;
  cursors: Record<string, number>;
  lag: number | null;
  status: HealthStatus;
}

export interface TickResult {
  skipped: boolean;
  safeHead?: bigint;
  chunks: Record<string, number>;
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);

export class Indexer {
  /** Next block to fetch, per stream. */
  private readonly next = new Map<string, bigint>();
  /** Last committed block, per stream (startBlock - 1 before the first chunk). */
  private readonly cursor = new Map<string, bigint>();
  private initialized = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  private current: Promise<void> | undefined;
  safeHead: bigint | undefined;
  readonly opts: SyncOptions;

  constructor(
    private readonly rpc: RpcClient,
    private readonly store: Store,
    private readonly streams: StreamSpec[],
    opts: Partial<SyncOptions> = {},
    private readonly log?: Logger,
  ) {
    this.opts = { ...defaultSyncOptions, ...opts };
    if (this.opts.maxBlockRange > rpc.opts.maxBlockRange) throw new Error("maxBlockRange exceeds the RPC cap");
  }

  /** Loads cursors and rewinds each stream by the reorg margin. Runs once, before the first tick. */
  async init(): Promise<void> {
    const saved = await readCursors(this.store);
    for (const s of this.streams) {
      const c = saved[s.name];
      this.cursor.set(s.name, c ?? s.startBlock - 1n);
      this.next.set(s.name, c === undefined ? s.startBlock : max(s.startBlock, c - BigInt(this.opts.reorgMargin)));
      this.log?.info({ stream: s.name, cursor: c?.toString() ?? null, resumeFrom: this.next.get(s.name)!.toString() }, "stream resume");
    }
    this.initialized = true;
  }

  /** One sync pass: for each stream, up to maxChunksPerTick chunks, never past the safe head. */
  async tick(): Promise<TickResult> {
    if (!this.initialized) await this.init();
    if (this.rpc.breaker.isOpen()) {
      this.log?.warn("rpc breaker open, skipping tick");
      return { skipped: true, chunks: {} };
    }
    const latest = await this.rpc.getBlockNumber();
    const safeHead = latest - BigInt(this.opts.confirmations);
    this.safeHead = safeHead;
    const results = await Promise.allSettled(this.streams.map((s) => this.syncStream(s, safeHead)));
    const chunks: Record<string, number> = {};
    results.forEach((r, i) => {
      if (r.status === "fulfilled") chunks[this.streams[i]!.name] = r.value;
    });
    const failed = results.find((r) => r.status === "rejected");
    if (failed) throw (failed as PromiseRejectedResult).reason;
    return { skipped: false, safeHead, chunks };
  }

  private async syncStream(s: StreamSpec, safeHead: bigint): Promise<number> {
    let n = 0;
    const from0 = this.next.get(s.name)!;
    for (; n < this.opts.maxChunksPerTick; n++) {
      const from = this.next.get(s.name)!;
      if (from > safeHead) break;
      const to = min(from + BigInt(this.opts.maxBlockRange) - 1n, safeHead);
      await this.processChunk(s, from, to);
      this.next.set(s.name, to + 1n);
      this.cursor.set(s.name, to);
    }
    if (n > 0) {
      const cursor = this.cursor.get(s.name)!;
      this.log?.info(
        { stream: s.name, from: from0.toString(), to: cursor.toString(), chunks: n, remaining: (safeHead - cursor).toString() },
        "synced",
      );
    }
    return n;
  }

  /** Fetches one range and commits its rows and the new cursor in one transaction. */
  private async processChunk(s: StreamSpec, from: bigint, to: bigint): Promise<void> {
    const logs = await this.rpc.getLogs(s.query(from, to));
    const numbers = [...new Set(logs.map((l) => l.blockNumber))];
    const times = await knownBlockTimes(this.store, numbers);
    const missing = numbers.filter((n) => !times.has(n));
    const statements: Statement[] = [];
    if (missing.length > 0) {
      const fetched = await this.rpc.getBlockTimes(missing);
      for (const [n, t] of fetched) {
        times.set(n, t);
        statements.push(blockStatement(n, t));
      }
    }
    for (const log of logs) statements.push(...s.statements(log, times.get(log.blockNumber)!));
    statements.push(cursorStatement(s.name, to));
    await this.store.batch(statements);
  }

  /** Ticks until every stream has reached `target` (default: the safe head at the time). For tests and scripts. */
  async syncTo(target?: bigint, maxTicks = 10_000): Promise<void> {
    for (let i = 0; i < maxTicks; i++) {
      const r = await this.tick();
      const goal = target ?? r.safeHead ?? 0n;
      if ([...this.cursor.values()].every((c) => c >= goal)) return;
    }
    throw new Error(`syncTo(${target}) did not finish in ${maxTicks} ticks`);
  }

  health(): Health {
    const cursors = Object.fromEntries([...this.cursor].map(([k, v]) => [k, Number(v)]));
    const lag = this.safeHead === undefined ? null : lagOf(this.safeHead, [...this.cursor.values()]);
    let status: HealthStatus = "ok";
    if (this.rpc.breaker.isOpen()) status = "rpc_down";
    else if (lag === null || lag > BigInt(this.opts.maxLag)) status = "stale";
    return { safeHead: this.safeHead === undefined ? null : Number(this.safeHead), cursors, lag: lag === null ? null : Number(lag), status };
  }

  /** Runs tick() every tickMs (measured from the end of the previous tick) until stop(). */
  start(): void {
    if (this.running) return;
    this.running = true;
    const loop = () => {
      this.current = this.tick().then(
        () => undefined,
        (err: Error) => this.log?.error({ err: err.message }, "tick failed"),
      );
      void this.current.then(() => {
        if (this.running) this.timer = setTimeout(loop, this.opts.tickMs);
      });
    };
    loop();
  }

  /** Stops the loop and waits for a tick in progress to finish. */
  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    await this.current;
  }
}
