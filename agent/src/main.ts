import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { RequestVerifier } from "./api/auth";
import { Ledger } from "./api/ledger";
import { Shops } from "./api/shops";
import { loadConfig, startupSummary } from "./config";
import { aheadStreams, Indexer } from "./indexer/sync";
import { createLogger } from "./log";
import { RpcClient, viemReader } from "./rpc/client";
import { createApp } from "./server";
import { SqliteStore } from "./store/sqlite";
import { privateKeyToAccount } from "viem/accounts";
import { AgentMonitor } from "./underwriter/agentStatus";
import { viemPoolReader } from "./underwriter/chain";
import { DeadLetters, NearAiClient, rationaleWriter } from "./underwriter/llm";
import { Underwriter } from "./underwriter/service";
import { viemWatchdogChain } from "./watchdog/chain";
import { Watchdog } from "./watchdog/watchdog";

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
} catch (err) {
  // One readable message (it lists every bad value), not a stack trace, in `docker compose logs`.
  console.error((err as Error).message);
  process.exit(1);
}
const log = createLogger(config.LOG_LEVEL);

const rpc = new RpcClient(viemReader(config.RPC_URL, config.RPC_TIMEOUT_MS), {
  timeoutMs: config.RPC_TIMEOUT_MS,
  retries: config.RPC_RETRIES,
  concurrency: config.RPC_CONCURRENCY,
  perSecond: config.RPC_PER_SECOND,
  breakerFailures: config.BREAKER_FAILURES,
  breakerCooldownMs: config.BREAKER_COOLDOWN_MS,
  maxBlockRange: config.MAX_BLOCK_RANGE,
});

// Fail fast if the RPC is on another chain than the config says (e.g. the real testnet instead of the fork).
const chainId = await fetch(config.RPC_URL, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
  signal: AbortSignal.timeout(config.RPC_TIMEOUT_MS),
})
  .then((r) => r.json() as Promise<{ result: string }>)
  .then((j) => Number(BigInt(j.result)));
if (chainId !== config.CHAIN_ID) {
  log.fatal({ expected: config.CHAIN_ID, actual: chainId }, "RPC chain ID does not match CHAIN_ID");
  process.exit(1);
}

const store = new SqliteStore(config.DB_PATH);
const indexer = new Indexer(
  rpc,
  store,
  aheadStreams(config.deployment, config.TRANSFER_LOOKBACK_BLOCKS),
  {
    confirmations: config.CONFIRMATIONS,
    maxBlockRange: config.MAX_BLOCK_RANGE,
    maxChunksPerTick: config.MAX_CHUNKS_PER_TICK,
    reorgMargin: config.REORG_MARGIN,
    maxLag: config.MAX_LAG,
    tickMs: config.TICK_MS,
  },
  log,
);

log.info(
  startupSummary(config, chainId),
  "agent starting",
);
// The offer-signing key. Only its address is ever logged.
const account = config.AGENT_PRIVATE_KEY ? privateKeyToAccount(config.AGENT_PRIVATE_KEY as `0x${string}`) : undefined;
const reader = viemPoolReader(config.RPC_URL, config.deployment.pool, config.RPC_TIMEOUT_MS);
const monitor = new AgentMonitor(reader, account?.address, undefined, log);
const deadLetters = new DeadLetters(config.ERRORS_LOG, config.DISCORD_WEBHOOK_URL, fetch, log);
const llm =
  config.NEARAI_API_KEY && config.NEARAI_MODEL
    ? new NearAiClient({ apiKey: config.NEARAI_API_KEY, model: config.NEARAI_MODEL, baseUrl: config.NEARAI_BASE_URL, maxTokens: config.NEARAI_MAX_TOKENS })
    : undefined;
log.info({ llm: llm ? config.NEARAI_MODEL : "template only" }, "rationale writer");
const underwriter = new Underwriter({
  store,
  indexer,
  reader,
  monitor,
  account,
  chainId,
  pool: config.deployment.pool,
  rationale: rationaleWriter(llm, deadLetters, log),
  log,
});

// The watchdog: a session key on the pool owner's smart account that can only revoke the agent or pause.
const watchdogChain =
  config.OWNER_ACCOUNT && config.WATCHDOG_PRIVATE_KEY
    ? viemWatchdogChain({ rpcUrl: config.RPC_URL, chainId, pool: config.deployment.pool, account: config.OWNER_ACCOUNT, sessionKey: config.WATCHDOG_PRIVATE_KEY as `0x${string}`, timeoutMs: config.RPC_TIMEOUT_MS })
    : undefined;
const watchdog = new Watchdog({
  store,
  chain: watchdogChain,
  agentOnChain: () => reader.agentOnChain(),
  myAgent: account?.address,
  dailyPrincipalLimit: config.WATCHDOG_DAILY_PRINCIPAL,
  log,
});
log.info({ ownerAccount: config.OWNER_ACCOUNT ?? null, watchdogKey: watchdogChain?.key ?? null }, "watchdog");

indexer.start();
monitor.start();
watchdog.start();
const app = createApp({
  indexer,
  agentStatus: () => monitor.status(),
  watchdog,
  underwriter,
  ledger: new Ledger(store, (b) => reader.blockTime(b)),
  shops: new Shops(store, chainId, (b) => reader.blockTime(b)),
  verifier: new RequestVerifier(chainId),
  corsOrigins: config.CORS_ORIGINS,
  ipHeader: config.TRUSTED_IP_HEADER,
  remoteAddress: (c) => getConnInfo(c).remote.address,
  log,
});
const server = serve({ fetch: app.fetch, port: config.PORT }, (info) =>
  log.info({ port: info.port }, "http listening"),
);

const shutdown = async (signal: string) => {
  log.info({ signal }, "shutting down");
  server.close();
  monitor.stop();
  watchdog.stop();
  await indexer.stop();
  await store.close();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
