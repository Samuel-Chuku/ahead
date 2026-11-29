import { createPublicClient, hexToBigInt, http, numberToHex, type Address, type Hex } from "viem";

/** A log as returned by eth_getLogs, with numbers parsed. */
export interface RawLog {
  address: Address;
  topics: Hex[];
  data: Hex;
  blockNumber: bigint;
  transactionHash: Hex;
  logIndex: number;
}

export interface LogQuery {
  address: Address | Address[];
  fromBlock: bigint;
  toBlock: bigint;
  /** Restrict to these event signatures (topic 0). */
  topic0?: Hex[];
}

/** The raw chain calls the indexer needs. `viemReader` is the real one; tests pass fakes. */
export interface ChainReader {
  getBlockNumber(signal: AbortSignal): Promise<bigint>;
  getLogs(query: LogQuery, signal: AbortSignal): Promise<RawLog[]>;
  /** Timestamps (seconds) of `numbers`, fetched in one JSON-RPC batch. */
  getBlocks(numbers: bigint[], signal: AbortSignal): Promise<{ number: bigint; timestamp: number }[]>;
}

export interface RpcOptions {
  timeoutMs: number;
  retries: number;
  /** Backoff before retry n (1-based) is `backoffMs * 2^(n-1)`: 1 s, 2 s, 4 s. */
  backoffMs: number;
  concurrency: number;
  perSecond: number;
  breakerFailures: number;
  breakerCooldownMs: number;
  maxBlockRange: number;
  /** Most blocks per JSON-RPC batch in getBlockTimes. */
  blockBatchSize: number;
}

export const defaultRpcOptions: RpcOptions = {
  timeoutMs: 10_000,
  retries: 3,
  backoffMs: 1_000,
  concurrency: 5,
  perSecond: 10,
  breakerFailures: 5,
  breakerCooldownMs: 30_000,
  maxBlockRange: 1_000,
  blockBatchSize: 100,
};

export class TimeoutError extends Error {
  constructor(what: string, ms: number) {
    super(`${what} timed out after ${ms} ms`);
    this.name = "TimeoutError";
  }
}
export class BreakerOpenError extends Error {
  constructor() {
    super("RPC circuit breaker is open");
    this.name = "BreakerOpenError";
  }
}
export class RangeTooLargeError extends Error {
  constructor(from: bigint, to: bigint, max: number) {
    super(`getLogs range ${from}-${to} spans more than ${max} blocks`);
    this.name = "RangeTooLargeError";
  }
}

/** At most `concurrency` calls in flight and at most `perSecond` started in any 1-second window. */
export class Limiter {
  private active = 0;
  private starts: number[] = [];
  private queue: (() => void)[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Highest number of calls ever in flight at once. */
  maxActive = 0;

  constructor(
    private readonly concurrency: number,
    private readonly perSecond: number,
  ) {}

  /** Resolves with a release function once the call may start. */
  acquire(): Promise<() => void> {
    return new Promise((resolve) => {
      this.queue.push(() => {
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.active--;
          this.pump();
        });
      });
      this.pump();
    });
  }

  private pump(): void {
    while (this.queue.length > 0 && this.active < this.concurrency) {
      const now = Date.now();
      while (this.starts.length > 0 && now - this.starts[0]! >= 1000) this.starts.shift();
      if (this.starts.length >= this.perSecond) {
        if (!this.timer) {
          this.timer = setTimeout(() => {
            this.timer = undefined;
            this.pump();
          }, this.starts[0]! + 1000 - now);
        }
        return;
      }
      this.active++;
      this.maxActive = Math.max(this.maxActive, this.active);
      this.starts.push(now);
      this.queue.shift()!();
    }
  }
}

export type BreakerState = "closed" | "open" | "half_open";

/** Opens after `threshold` failures in a row; after `cooldownMs` lets one probe through. */
export class Breaker {
  private failures = 0;
  private openedAt = 0;
  private probing = false;
  private _state: BreakerState = "closed";

  constructor(
    private readonly threshold: number,
    private readonly cooldownMs: number,
  ) {}

  get state(): BreakerState {
    return this._state;
  }

  /** True while open and still cooling down. Callers skip work while this is true. */
  isOpen(): boolean {
    return this._state === "open" && Date.now() - this.openedAt < this.cooldownMs;
  }

  /** Whether a call may go out now. In half-open state only one probe is allowed at a time. */
  tryAcquire(): boolean {
    if (this._state === "closed") return true;
    if (this._state === "open") {
      if (Date.now() - this.openedAt < this.cooldownMs) return false;
      this._state = "half_open";
    }
    if (this.probing) return false;
    this.probing = true;
    return true;
  }

  success(): void {
    this.failures = 0;
    this.probing = false;
    this._state = "closed";
  }

  failure(): void {
    this.probing = false;
    this.failures++;
    if (this._state === "half_open" || this.failures >= this.threshold) {
      this._state = "open";
      this.openedAt = Date.now();
    }
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * The indexer's only way to reach the chain. Every attempt goes through the breaker, the limiter and a
 * timeout; failed attempts are retried with backoff. getLogs refuses ranges over `maxBlockRange`.
 */
export class RpcClient {
  readonly breaker: Breaker;
  readonly limiter: Limiter;
  readonly opts: RpcOptions;
  /** Calls made, by method (one per logical call, not per attempt). */
  readonly calls: Record<string, number> = {};
  /** Attempts sent to the reader, including retries. */
  attempts = 0;

  constructor(
    private readonly reader: ChainReader,
    opts: Partial<RpcOptions> = {},
  ) {
    this.opts = { ...defaultRpcOptions, ...opts };
    this.breaker = new Breaker(this.opts.breakerFailures, this.opts.breakerCooldownMs);
    this.limiter = new Limiter(this.opts.concurrency, this.opts.perSecond);
  }

  getBlockNumber(): Promise<bigint> {
    return this.call("eth_blockNumber", (s) => this.reader.getBlockNumber(s));
  }

  getLogs(query: LogQuery): Promise<RawLog[]> {
    const span = query.toBlock - query.fromBlock + 1n;
    if (span < 1n || span > BigInt(this.opts.maxBlockRange)) {
      return Promise.reject(new RangeTooLargeError(query.fromBlock, query.toBlock, this.opts.maxBlockRange));
    }
    return this.call("eth_getLogs", (s) => this.reader.getLogs(query, s));
  }

  /** Timestamps for `numbers`: one logical call, sent as JSON-RPC batches of at most `blockBatchSize`. */
  async getBlockTimes(numbers: bigint[]): Promise<Map<bigint, number>> {
    this.calls.getBlockTimes = (this.calls.getBlockTimes ?? 0) + 1;
    const unique = [...new Set(numbers)];
    const out = new Map<bigint, number>();
    for (let i = 0; i < unique.length; i += this.opts.blockBatchSize) {
      const group = unique.slice(i, i + this.opts.blockBatchSize);
      const blocks = await this.call("eth_getBlockByNumber[]", (s) => this.reader.getBlocks(group, s));
      for (const b of blocks) out.set(b.number, b.timestamp);
    }
    for (const n of unique) if (!out.has(n)) throw new Error(`block ${n} missing from RPC response`);
    return out;
  }

  /** Total logical calls across methods. */
  get totalCalls(): number {
    return Object.values(this.calls).reduce((a, b) => a + b, 0);
  }

  private async call<T>(method: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.calls[method] = (this.calls[method] ?? 0) + 1;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.attempt(method, fn);
      } catch (err) {
        if (err instanceof BreakerOpenError || attempt >= this.opts.retries) throw err;
        await sleep(this.opts.backoffMs * 2 ** attempt);
      }
    }
  }

  private async attempt<T>(method: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const release = await this.limiter.acquire();
    try {
      if (!this.breaker.tryAcquire()) throw new BreakerOpenError();
      this.attempts++;
      try {
        const result = await withTimeout(method, this.opts.timeoutMs, fn);
        this.breaker.success();
        return result;
      } catch (err) {
        this.breaker.failure();
        throw err;
      }
    } finally {
      release();
    }
  }
}

/** Runs `fn` with an AbortSignal and rejects with TimeoutError after `ms`, whether or not `fn` settles. */
export function withTimeout<T>(what: string, ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      ctrl.abort();
      reject(new TimeoutError(what, ms));
    }, ms);
    fn(ctrl.signal).then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

interface RpcLogJson {
  address: Address;
  topics: Hex[];
  data: Hex;
  blockNumber: Hex;
  transactionHash: Hex;
  logIndex: Hex;
  removed?: boolean;
}

/** The real ChainReader over HTTP JSON-RPC, using viem. viem's own retries are off; RpcClient owns them. */
export function viemReader(url: string, timeoutMs = defaultRpcOptions.timeoutMs): ChainReader {
  const plain = createPublicClient({ transport: http(url, { retryCount: 0, timeout: timeoutMs }) });
  // Requests issued in the same tick go out as one JSON-RPC batch.
  const batched = createPublicClient({
    transport: http(url, { retryCount: 0, timeout: timeoutMs, batch: { batchSize: 1000, wait: 0 } }),
  });
  return {
    getBlockNumber: () => plain.getBlockNumber({ cacheTime: 0 }),
    async getLogs(q) {
      const logs = (await plain.request({
        method: "eth_getLogs",
        params: [
          {
            address: q.address,
            fromBlock: numberToHex(q.fromBlock),
            toBlock: numberToHex(q.toBlock),
            ...(q.topic0 ? { topics: [q.topic0] } : {}),
          },
        ],
      })) as unknown as RpcLogJson[];
      return logs
        .filter((l) => !l.removed)
        .map((l) => ({
          address: l.address,
          topics: l.topics,
          data: l.data,
          blockNumber: hexToBigInt(l.blockNumber),
          transactionHash: l.transactionHash,
          logIndex: Number(hexToBigInt(l.logIndex)),
        }));
    },
    async getBlocks(numbers) {
      const blocks = await Promise.all(numbers.map((n) => batched.getBlock({ blockNumber: n })));
      return blocks.map((b) => ({ number: b.number, timestamp: Number(b.timestamp) }));
    },
  };
}
