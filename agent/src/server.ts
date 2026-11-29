import { Hono } from "hono";
import type { Indexer } from "./indexer/sync";

/** HTTP API. Phase 2 has GET /health only; Phase 3 adds the offer routes. */
export function createApp(indexer: Pick<Indexer, "health">): Hono {
  const app = new Hono();
  app.get("/health", (c) => c.json(indexer.health()));
  return app;
}
