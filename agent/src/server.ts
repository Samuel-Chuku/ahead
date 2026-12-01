import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { getAddress, isAddress, isHex } from "viem";
import { z } from "zod";
import { AuthFailure, type RequestVerifier } from "./api/auth";
import { HOUR_MS, MINUTE_MS, RateLimit } from "./api/limits";
import type { Indexer } from "./indexer/sync";
import type { Logger } from "./log";
import type { AgentStatus } from "./underwriter/agentStatus";
import { RefusedError, type Underwriter } from "./underwriter/service";

export interface AppDeps {
  indexer: Pick<Indexer, "health">;
  /** The agent key check; absent in indexer-only setups. */
  agentStatus?: () => AgentStatus;
  /** The offer routes are mounted only when an underwriter is given. */
  underwriter?: Pick<Underwriter, "requestOffer" | "currentOffer" | "decisions" | "preview">;
  verifier?: RequestVerifier;
  /** Browser origins allowed to call the API (the web app). Requests from any other Origin get 403. */
  corsOrigins?: string[];
  /** Header carrying the real client IP behind a proxy (e.g. cf-connecting-ip). */
  ipHeader?: string;
  /** Socket address when no proxy header is set. */
  remoteAddress?: (c: Context) => string | undefined;
  limits?: { perMerchantPerHour?: number; globalPerHour?: number; featuresPerMinutePerIp?: number };
  /** Clock for the rate limits, in milliseconds. */
  nowMs?: () => number;
  log?: Logger;
}

const address = z.string().refine((s) => isAddress(s), "invalid address").transform((s) => getAddress(s));
const hex32 = z.string().refine((s) => isHex(s) && s.length === 66, "must be 32 bytes of hex");
const offerBody = z
  .object({
    merchant: address,
    request: z.object({
      merchant: address,
      issuedAt: z.number().int().nonnegative().max(2 ** 53),
      requestId: hex32,
    }),
    signature: z.string().refine((s) => isHex(s) && s.length >= 130 && s.length <= 140, "invalid signature"),
  })
  .strict();

/** BigInts as decimal strings in JSON responses. */
const json = (c: Context, body: unknown, status = 200) =>
  c.newResponse(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)), status as 200, {
    "content-type": "application/json",
  });

/** HTTP API: /health always; the offer routes when an underwriter is configured. */
export function createApp(deps: AppDeps | Pick<Indexer, "health">): Hono {
  const d: AppDeps = "indexer" in deps ? deps : { indexer: deps };
  const app = new Hono();
  const allowed = new Set((d.corsOrigins ?? []).map((o) => o.replace(/\/$/, "")));

  // A browser Origin that is not on the list is refused outright, not just left without CORS headers.
  app.use("*", async (c, next) => {
    const origin = c.req.header("origin");
    if (origin && !allowed.has(origin.replace(/\/$/, ""))) return json(c, { error: "origin_not_allowed" }, 403);
    await next();
  });
  app.use("*", cors({ origin: (o) => (allowed.has(o) ? o : null), allowMethods: ["GET", "POST"], allowHeaders: ["content-type"], maxAge: 600 }));
  app.use("*", bodyLimit({ maxSize: 4 * 1024, onError: (c) => json(c, { error: "body_too_large" }, 413) }));

  app.get("/health", (c) => json(c, { ...d.indexer.health(), agent: d.agentStatus?.() ?? "missing" }));

  const uw = d.underwriter;
  if (!uw || !d.verifier) return app;
  const verifier = d.verifier;
  const perMerchant = new RateLimit(d.limits?.perMerchantPerHour ?? 3, HOUR_MS, d.nowMs);
  const global = new RateLimit(d.limits?.globalPerHour ?? 30, HOUR_MS, d.nowMs);
  const featuresPerIp = new RateLimit(d.limits?.featuresPerMinutePerIp ?? 30, MINUTE_MS, d.nowMs);
  const clientIp = (c: Context) => (d.ipHeader ? c.req.header(d.ipHeader)?.split(",")[0]?.trim() : undefined) ?? d.remoteAddress?.(c) ?? "unknown";

  const refused = (c: Context, err: unknown) => {
    if (err instanceof RefusedError) return json(c, { error: err.code }, err.httpStatus);
    d.log?.error({ err: (err as Error).message }, "request failed");
    return json(c, { error: "internal_error" }, 500);
  };

  app.post("/offers", async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return json(c, { error: "invalid_json" }, 400);
    }
    const parsed = offerBody.safeParse(raw);
    if (!parsed.success) return json(c, { error: "invalid_request", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, 400);
    const { merchant, request, signature } = parsed.data;
    try {
      await verifier.verify(merchant, { merchant: request.merchant, issuedAt: BigInt(request.issuedAt), requestId: request.requestId as `0x${string}` }, signature as `0x${string}`);
    } catch (err) {
      if (err instanceof AuthFailure) return json(c, { error: err.code }, 401);
      throw err;
    }
    const key = merchant.toLowerCase();
    if (!perMerchant.check(key) || !global.check("all")) {
      const existing = await uw.currentOffer(merchant).catch(() => null);
      return json(c, { error: perMerchant.check(key) ? "rate_limited_global" : "rate_limited", existing }, 429);
    }
    perMerchant.take(key);
    global.take("all");
    try {
      return json(c, await uw.requestOffer(merchant));
    } catch (err) {
      return refused(c, err);
    }
  });

  app.get("/offers/:merchant", async (c) => {
    const m = address.safeParse(c.req.param("merchant"));
    if (!m.success) return json(c, { error: "invalid_address" }, 400);
    const offer = await uw.currentOffer(m.data);
    return offer ? json(c, offer) : json(c, { error: "no_open_offer" }, 404);
  });

  app.get("/decisions", async (c) => {
    const limit = z.coerce.number().int().min(1).max(100).default(20).safeParse(c.req.query("limit") ?? undefined);
    if (!limit.success) return json(c, { error: "invalid_limit" }, 400);
    return json(c, await uw.decisions(limit.data));
  });

  app.get("/merchants/:address/features", async (c) => {
    const m = address.safeParse(c.req.param("address"));
    if (!m.success) return json(c, { error: "invalid_address" }, 400);
    if (!featuresPerIp.take(clientIp(c))) return json(c, { error: "rate_limited" }, 429);
    try {
      return json(c, await uw.preview(m.data));
    } catch (err) {
      return refused(c, err);
    }
  });

  return app;
}
