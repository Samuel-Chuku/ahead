import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Indexer, aheadStreams, type SyncOptions } from "../../src/indexer/sync";
import { RpcClient, type RpcOptions } from "../../src/rpc/client";
import { SqliteStore, type SqliteStoreOptions } from "../../src/store/sqlite";
import { DEP, FakeChain } from "./fakeChain";

/** tUSD8 stream starts at deployBlock - LOOKBACK = 500 in these tests. */
export const LOOKBACK = 500;

export function tmpDb(): string {
  return join(mkdtempSync(join(tmpdir(), "ahead-agent-")), "index.sqlite");
}

export interface Rig {
  chain: FakeChain;
  store: SqliteStore;
  rpc: RpcClient;
  indexer: Indexer;
}

/** A fake chain, a store and an indexer over them. RPC rate limit is lifted so tests run at full speed. */
export function rig(
  o: { chain?: FakeChain; path?: string; rpc?: Partial<RpcOptions>; sync?: Partial<SyncOptions>; store?: SqliteStoreOptions } = {},
): Rig {
  const chain = o.chain ?? new FakeChain();
  const store = new SqliteStore(o.path ?? ":memory:", o.store);
  const rpc = new RpcClient(chain, { perSecond: 100_000, ...o.rpc });
  const indexer = new Indexer(rpc, store, aheadStreams(DEP, LOOKBACK), o.sync);
  return { chain, store, rpc, indexer };
}

/** A new indexer on an existing chain and database file, as after a restart. */
export function restart(r: Rig, path: string, o: { sync?: Partial<SyncOptions> } = {}): Rig {
  return rig({ chain: r.chain, path, sync: o.sync });
}
