import { Hono } from "hono";
import type { Indexer } from "./indexer/sync";
import type { AgentStatus } from "./underwriter/agentStatus";

export interface AppDeps {
  indexer: Pick<Indexer, "health">;
  /** The agent key check; absent in indexer-only setups. */
  agentStatus?: () => AgentStatus;
}

/** HTTP API. GET /health: index freshness and whether this service may sign offers. */
export function createApp(deps: AppDeps | Pick<Indexer, "health">): Hono {
  const d: AppDeps = "indexer" in deps ? deps : { indexer: deps };
  const app = new Hono();
  app.get("/health", (c) => c.json({ ...d.indexer.health(), agent: d.agentStatus?.() ?? "missing" }));
  return app;
}
