import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { getAddress, isAddress, isHex } from "viem";
import { z } from "zod";
import { AuthFailure, type RequestVerifier } from "./api/auth";
import { DAYS_MAX, parseCursor, SALES_LIMIT_MAX, type Ledger } from "./api/ledger";
import { HOUR_MS, MINUTE_MS, RateLimit } from "./api/limits";
import { ShopError, type Shops } from "./api/shops";
import type { Indexer } from "./indexer/sync";
import type { Logger } from "./log";
import type { Watchdog } from "./watchdog/watchdog";
import type { AgentStatus } from "./underwriter/agentStatus";
import { TIERS } from "./underwriter/policy";
import { RefusedError, type Underwriter } from "./underwriter/service";

export interface AppDeps {
  indexer: Pick<Indexer, "health">;
  /** The agent key check; absent in indexer-only setups. */
  agentStatus?: () => AgentStatus;
  /** The watchdog (GET /watchdog); absent when no owner account and session key are configured. */
  watchdog?: Pick<Watchdog, "status">;
  /** The offer routes are mounted only when an underwriter is given. */
  underwriter?: Pick<Underwriter, "requestOffer" | "currentOffer" | "decisions" | "preview">;
  verifier?: RequestVerifier;
  /** The read-only routes (a merchant's sales, advance and days; the pool's ledger) are mounted only when a ledger is given. */
  ledger?: Pick<Ledger, "sales" | "advance" | "days" | "pool" | "purchases" | "controls">;
  /** The shop directory and shop names (GET /merchants, POST /merchants/:address/profile); mounted with the ledger. */
  shops?: Pick<Shops, "list" | "saveProfile">;
  /** Browser origins allowed to call the API (the web app). Requests from any other Origin get 403. */
  corsOrigins?: string[];
  /** Header carrying the real client IP behind a proxy (e.g. cf-connecting-ip). */
  ipHeader?: string;
  /** Socket address when no proxy header is set. */
  remoteAddress?: (c: Context) => string | undefined;
  limits?: {
    perMerchantPerHour?: number;
    globalPerHour?: number;
    featuresPerMinutePerIp?: number;
    readsPerMinutePerIp?: number;
    profilesPerShopPerHour?: number;
    profilesPerHour?: number;
  };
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
const profileBody = z
  .object({
    profile: z
      .object({
        merchant: address,
        name: z.string().max(64),
        category: z.string().max(32),
        issuedAt: z.number().int().nonnegative().max(2 ** 53),
      })
      .strict(),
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

  // The pool owner's smart account and the watchdog's session on it: its scope, expiry, and everything it did.
  app.get("/watchdog", async (c) => {
    if (!d.watchdog) return json(c, { armed: false, session: null, rules: [], actions: [] });
    try {
      return json(c, await d.watchdog.status());
    } catch (err) {
      d.log?.error({ err: (err as Error).message }, "watchdog status failed");
      return json(c, { error: "internal_error" }, 500);
    }
  });

  const clientIp = (c: Context) => (d.ipHeader ? c.req.header(d.ipHeader)?.split(",")[0]?.trim() : undefined) ?? d.remoteAddress?.(c) ?? "unknown";
  /** The last block the indexer has fully read from the Ahead contracts; null until it has loaded its cursors. */
  const asOfBlock = (): number | null => d.indexer.health().cursors["ahead"] ?? null;

  const ledger = d.ledger;
  if (ledger) {
    // The web app polls these every 5 seconds per open tab, so they get their own, wider per-IP limit.
    const readsPerIp = new RateLimit(d.limits?.readsPerMinutePerIp ?? 240, MINUTE_MS, d.nowMs);
    const limit = z.coerce.number().int().min(1).max(SALES_LIMIT_MAX).default(50);
    const days = z.coerce.number().int().min(1).max(DAYS_MAX).default(35);

    /** Applies the rate limit and reads the as-of block, or answers with the error. */
    const readIndex = async (c: Context, run: (asOf: number) => Promise<Record<string, unknown> | Response>) => {
      if (!readsPerIp.take(clientIp(c))) return json(c, { error: "rate_limited" }, 429);
      const asOf = asOfBlock();
      if (asOf === null) return json(c, { error: "index_starting" }, 503);
      try {
        const body = await run(asOf);
        return body instanceof Response ? body : json(c, { asOfBlock: asOf, ...body });
      } catch (err) {
        d.log?.error({ err: (err as Error).message }, "read failed");
        return json(c, { error: "internal_error" }, 500);
      }
    };
    /** The same, for a route under /merchants/:address: the address is checked first. */
    const read = (c: Context, run: (merchant: string, asOf: number) => Promise<Record<string, unknown> | Response>) => {
      const m = address.safeParse(c.req.param("address"));
      if (!m.success) return json(c, { error: "invalid_address" }, 400);
      return readIndex(c, (asOf) => run(m.data, asOf));
    };

    app.get("/merchants/:address/sales", (c) =>
      read(c, async (merchant, asOf) => {
        const l = limit.safeParse(c.req.query("limit") ?? undefined);
        if (!l.success) return json(c, { error: "invalid_limit" }, 400);
        const rawBefore = c.req.query("before");
        const before = rawBefore === undefined ? undefined : parseCursor(rawBefore);
        if (before === null) return json(c, { error: "invalid_cursor" }, 400);
        return ledger.sales(merchant, asOf, { limit: l.data, before });
      }),
    );

    // What one wallet bought, from which shop, and whether each purchase repaid that shop's advance.
    app.get("/payers/:address/purchases", (c) =>
      read(c, async (payer, asOf) => {
        const l = limit.safeParse(c.req.query("limit") ?? undefined);
        if (!l.success) return json(c, { error: "invalid_limit" }, 400);
        const rawBefore = c.req.query("before");
        const before = rawBefore === undefined ? undefined : parseCursor(rawBefore);
        if (before === null) return json(c, { error: "invalid_cursor" }, 400);
        return ledger.purchases(payer, asOf, { limit: l.data, before });
      }),
    );

    app.get("/merchants/:address/advance", (c) => read(c, async (merchant, asOf) => ({ advance: await ledger.advance(merchant, asOf) })));

    app.get("/merchants/:address/days", (c) =>
      read(c, async (merchant, asOf) => {
        const n = days.safeParse(c.req.query("days") ?? undefined);
        if (!n.success) return json(c, { error: "invalid_days" }, 400);
        return ledger.days(merchant, asOf, n.data);
      }),
    );

    const shops = d.shops;
    if (shops) {
      const profilesPerShop = new RateLimit(d.limits?.profilesPerShopPerHour ?? 5, HOUR_MS, d.nowMs);
      const profilesAll = new RateLimit(d.limits?.profilesPerHour ?? 60, HOUR_MS, d.nowMs);

      app.get("/merchants", (c) => readIndex(c, async (asOf) => ({ merchants: await shops.list(asOf) })));

      app.post("/merchants/:address/profile", async (c) => {
        const m = address.safeParse(c.req.param("address"));
        if (!m.success) return json(c, { error: "invalid_address" }, 400);
        let raw: unknown;
        try {
          raw = await c.req.json();
        } catch {
          return json(c, { error: "invalid_json" }, 400);
        }
        const parsed = profileBody.safeParse(raw);
        if (!parsed.success) return json(c, { error: "invalid_request", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, 400);
        const key = m.data.toLowerCase();
        if (!profilesPerShop.check(key) || !profilesAll.check("all")) return json(c, { error: "rate_limited" }, 429);
        const { profile, signature } = parsed.data;
        try {
          const stored = await shops.saveProfile(m.data, { ...profile, issuedAt: BigInt(profile.issuedAt) }, signature as `0x${string}`);
          profilesPerShop.take(key);
          profilesAll.take("all");
          return json(c, { profile: stored });
        } catch (err) {
          if (err instanceof ShopError) return json(c, { error: err.code }, err.httpStatus);
          d.log?.error({ err: (err as Error).message }, "profile write failed");
          return json(c, { error: "internal_error" }, 500);
        }
      });
    }

    // The owner's actions on the pool (agent set or revoked, pauses, limits, ownership), newest first.
    app.get("/controls", (c) =>
      readIndex(c, async (asOf) => {
        const l = limit.safeParse(c.req.query("limit") ?? undefined);
        if (!l.success) return json(c, { error: "invalid_limit" }, 400);
        return ledger.controls(asOf, l.data);
      }),
    );

    app.get("/pool", (c) =>
      readIndex(c, async (asOf) => {
        const l = limit.safeParse(c.req.query("limit") ?? undefined);
        if (!l.success) return json(c, { error: "invalid_limit" }, 400);
        return { ...(await ledger.pool(asOf, l.data)) };
      }),
    );
  }

  const uw = d.underwriter;
  if (!uw || !d.verifier) return app;
  const verifier = d.verifier;
  const perMerchant = new RateLimit(d.limits?.perMerchantPerHour ?? 3, HOUR_MS, d.nowMs);
  const global = new RateLimit(d.limits?.globalPerHour ?? 30, HOUR_MS, d.nowMs);
  const featuresPerIp = new RateLimit(d.limits?.featuresPerMinutePerIp ?? 30, MINUTE_MS, d.nowMs);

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
    return json(c, { asOfBlock: asOfBlock(), decisions: await uw.decisions(limit.data) });
  });

  app.get("/merchants/:address/features", async (c) => {
    const m = address.safeParse(c.req.param("address"));
    if (!m.success) return json(c, { error: "invalid_address" }, 400);
    if (!featuresPerIp.take(clientIp(c))) return json(c, { error: "rate_limited" }, 429);
    try {
      // The tier table travels with the features, so the merchant page's ladder never copies it.
      const tiers = TIERS.map(({ tier, minSales, minDays, feeBps, holdbackBps, termDays }) => ({ tier, minSales, minDays, feeBps, holdbackBps, termDays }));
      return json(c, { ...(await uw.preview(m.data)), tiers });
    } catch (err) {
      return refused(c, err);
    }
  });

  return app;
}
