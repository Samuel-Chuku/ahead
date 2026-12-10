import { aheadDeployment } from "@aevum-kit/aevum";
import { getAddress, isAddress, type Address } from "viem";
import { z } from "zod";

const int = (def: number, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  z.coerce.number().int().min(min).max(max).default(def);
const address = z
  .string()
  .refine((s) => isAddress(s), "not an address")
  .transform((s) => getAddress(s));

const envSchema = z.object({
  RPC_URL: z.url(),
  CHAIN_ID: z.coerce.number().int().positive(),
  DB_PATH: z.string().min(1).default("./data/ahead.sqlite"),
  PORT: int(8787, 1, 65535),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal", "silent"]).default("info"),

  // Deployment. Defaults come from packages/aevum (addresses.ts) for CHAIN_ID; set these to override,
  // e.g. after `make deploy-fork`, which gives new addresses on every run.
  TOKEN_ADDRESS: address.optional(),
  POOL_ADDRESS: address.optional(),
  CHECKOUT_ADDRESS: address.optional(),
  DEPLOY_BLOCK: z.coerce.bigint().nonnegative().optional(),

  // Underwriter. The offer-signing key; never logged. Without it the service indexes only and refuses offers.
  AGENT_PRIVATE_KEY: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/, "must be 0x followed by 64 hex characters")
    .optional(),

  // Watchdog (design doc 2026-12-10-smart-accounts). The pool owner's ERC-4337 smart account, and the session key
  // it gave the watchdog (may call only pool.revokeAgent and pool.pause; never logged). Both or neither.
  OWNER_ACCOUNT: address.optional(),
  WATCHDOG_PRIVATE_KEY: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/, "must be 0x followed by 64 hex characters")
    .optional(),
  // Principal accepted in 24 h above which the watchdog revokes the agent (raw 6-decimal units, below the pool's cap).
  WATCHDOG_DAILY_PRINCIPAL: z.coerce.bigint().positive().default(1_500_000n),

  // LLM rationale (NEAR AI Cloud). Without a key and model, every rationale is the template.
  NEARAI_API_KEY: z.string().min(1).optional(),
  NEARAI_MODEL: z.string().min(1).optional(),
  NEARAI_BASE_URL: z.url().default("https://cloud-api.near.ai/v1"),
  // Includes any hidden reasoning tokens, so it must leave room for them as well as the 2–4 sentences.
  NEARAI_MAX_TOKENS: int(1000, 50, 4000),
  // Failures (LLM, later the relayer) as JSON lines; optional Discord alerts.
  ERRORS_LOG: z.string().min(1).default("./logs/errors.jsonl"),
  DISCORD_WEBHOOK_URL: z.url().optional(),

  // API. Comma-separated browser origins allowed to call it (the web app); others get 403.
  CORS_ORIGINS: z
    .string()
    .default("")
    .transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean)),
  // Header with the real client IP behind a proxy (Caddy: x-forwarded-for; Cloudflare: cf-connecting-ip).
  TRUSTED_IP_HEADER: z.string().min(1).optional(),

  // Sync (design doc Section 18, item 7).
  CONFIRMATIONS: int(2),
  MAX_BLOCK_RANGE: int(1000, 1, 1000),
  MAX_CHUNKS_PER_TICK: int(20, 1),
  TICK_MS: int(5000, 1),
  REORG_MARGIN: int(20),
  TRANSFER_LOOKBACK_BLOCKS: int(604_800),
  MAX_LAG: int(30),

  // RPC limits.
  RPC_TIMEOUT_MS: int(10_000, 1),
  RPC_RETRIES: int(3, 0, 10),
  RPC_CONCURRENCY: int(5, 1),
  RPC_PER_SECOND: int(10, 1),
  BREAKER_FAILURES: int(5, 1),
  BREAKER_COOLDOWN_MS: int(30_000, 1),
});

export interface Deployment {
  token: Address;
  pool: Address;
  checkout: Address;
  deployBlock: bigint;
}

export type Config = Omit<
  z.infer<typeof envSchema>,
  "TOKEN_ADDRESS" | "POOL_ADDRESS" | "CHECKOUT_ADDRESS" | "DEPLOY_BLOCK"
> & { deployment: Deployment };

/** Parses the environment. Throws one error listing every missing or invalid value. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  // Empty values (as in .env.example) mean "use the default", not "0" or "".
  const present = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ""));
  const parsed = envSchema.safeParse(present);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid agent config:\n${problems}`);
  }
  const { TOKEN_ADDRESS, POOL_ADDRESS, CHECKOUT_ADDRESS, DEPLOY_BLOCK, ...rest } = parsed.data;
  const known = aheadDeployment(rest.CHAIN_ID);
  const token = TOKEN_ADDRESS ?? known?.token;
  const pool = POOL_ADDRESS ?? known?.pool;
  const checkout = CHECKOUT_ADDRESS ?? known?.checkout;
  const deployBlock = DEPLOY_BLOCK ?? known?.deployBlock;
  const missing = Object.entries({ TOKEN_ADDRESS: token, POOL_ADDRESS: pool, CHECKOUT_ADDRESS: checkout, DEPLOY_BLOCK: deployBlock })
    .filter(([, v]) => v === undefined)
    .map(([k]) => k);
  if (missing.length > 0) {
    throw new Error(
      `Invalid agent config: no Ahead deployment known for chain ${rest.CHAIN_ID}; set ${missing.join(", ")}`,
    );
  }
  return { ...rest, deployment: { token: token!, pool: pool!, checkout: checkout!, deployBlock: deployBlock! } };
}

/** What the agent logs about its config at startup: addresses and paths, never keys or URLs with secrets. */
export function startupSummary(config: Config, chainId: number) {
  return {
    chainId,
    checkout: config.deployment.checkout,
    pool: config.deployment.pool,
    token: config.deployment.token,
    deployBlock: config.deployment.deployBlock.toString(),
    db: config.DB_PATH,
    agentKeyConfigured: config.AGENT_PRIVATE_KEY !== undefined,
    llm: config.NEARAI_API_KEY && config.NEARAI_MODEL ? config.NEARAI_MODEL : "template only",
    discordAlerts: config.DISCORD_WEBHOOK_URL !== undefined,
    corsOrigins: config.CORS_ORIGINS,
  };
}
