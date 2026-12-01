import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Logger } from "../log";
import { Breaker, BreakerOpenError, TimeoutError, withTimeout } from "../rpc/client";
import type { Features } from "./features";
import type { Decision } from "./policy";
import { checkRationale, promptInput, SYSTEM_PROMPT, templateRationale } from "./rationale";
import type { RationaleWriter } from "./service";

export interface LlmOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  /** Retries after the first attempt. */
  retries: number;
  maxTokens: number;
  breakerFailures: number;
  breakerCooldownMs: number;
  /** At most this many calls per UTC day; after that, the template. */
  dailyLimit: number;
}

export const defaultLlmOptions = {
  baseUrl: "https://cloud-api.near.ai/v1",
  timeoutMs: 20_000,
  retries: 1,
  // 400 cut off ~12% of answers (hidden reasoning); 1,000 passed 20/20, longest 608 (benchmark, 2026-12-01).
  maxTokens: 1000,
  breakerFailures: 3,
  breakerCooldownMs: 120_000,
  dailyLimit: 200,
};

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** Appends failures to a JSON-lines file and optionally alerts a Discord webhook. Never includes secrets. */
export class DeadLetters {
  constructor(
    private readonly path: string | undefined,
    private readonly webhook: string | undefined,
    private readonly fetchFn: FetchFn = fetch,
    private readonly log?: Logger,
  ) {}

  write(kind: string, detail: Record<string, unknown>): void {
    const line = JSON.stringify({ time: new Date().toISOString(), kind, ...detail });
    if (this.path) {
      try {
        mkdirSync(dirname(this.path), { recursive: true });
        appendFileSync(this.path, line + "\n");
      } catch (err) {
        this.log?.warn({ err: (err as Error).message }, "could not write dead letter");
      }
    }
  }

  alert(text: string): void {
    if (!this.webhook) return;
    this.fetchFn(this.webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: text.slice(0, 1900) }),
      signal: AbortSignal.timeout(5_000),
    }).catch((err: Error) => this.log?.warn({ err: err.message }, "discord alert failed"));
  }
}

class LlmHttpError extends Error {
  constructor(readonly status: number) {
    super(`LLM HTTP ${status}`);
    this.name = "LlmHttpError";
  }
}

/** One chat completion from NEAR AI Cloud (OpenAI-compatible). Uses max_tokens, not max_completion_tokens. */
export class NearAiClient {
  readonly breaker: Breaker;
  private day = "";
  private callsToday = 0;
  readonly o: LlmOptions;

  constructor(
    opts: Partial<LlmOptions> & Pick<LlmOptions, "apiKey" | "model">,
    private readonly fetchFn: FetchFn = fetch,
  ) {
    this.o = { ...defaultLlmOptions, ...opts };
    this.breaker = new Breaker(this.o.breakerFailures, this.o.breakerCooldownMs);
  }

  /** Throws BreakerOpenError, TimeoutError, LlmHttpError or a daily-limit error; the caller falls back. */
  async complete(system: string, user: string): Promise<{ text: string; usage?: unknown; finishReason?: string }> {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.callsToday = 0;
    }
    if (this.callsToday >= this.o.dailyLimit) throw new Error("LLM daily limit reached");
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.o.retries; attempt++) {
      if (!this.breaker.tryAcquire()) throw new BreakerOpenError();
      this.callsToday++;
      try {
        const out = await withTimeout("LLM call", this.o.timeoutMs, (signal) => this.post(system, user, signal));
        this.breaker.success();
        return out;
      } catch (err) {
        this.breaker.failure();
        lastErr = err;
      }
    }
    throw lastErr;
  }

  private async post(system: string, user: string, signal: AbortSignal): Promise<{ text: string; usage?: unknown; finishReason?: string }> {
    const res = await this.fetchFn(`${this.o.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.o.apiKey}` },
      body: JSON.stringify({
        model: this.o.model,
        max_tokens: this.o.maxTokens,
        temperature: 0.2,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
      signal,
    });
    if (!res.ok) throw new LlmHttpError(res.status);
    const body = (await res.json()) as { choices?: { message?: { content?: string }; finish_reason?: string }[]; usage?: unknown };
    const text = body.choices?.[0]?.message?.content?.trim() ?? "";
    return { text, usage: body.usage, finishReason: body.choices?.[0]?.finish_reason };
  }
}

/**
 * The rationale writer: one LLM call per decision, kept only if it passes the number check; otherwise (no
 * client, breaker open, timeout, HTTP error, daily limit, failed check) the template.
 */
export function rationaleWriter(client: NearAiClient | undefined, deadLetters?: DeadLetters, log?: Logger): RationaleWriter {
  let alerted = false;
  return async ({ decision, features }: { decision: Decision; features: Features }) => {
    const template = () => ({ text: templateRationale(decision, features), source: "template" as const });
    if (!client) return template();
    let draft: string;
    try {
      const out = await client.complete(SYSTEM_PROMPT, promptInput(decision, features));
      // Cut off by the token limit: the text may end mid-sentence even if every number is in it.
      if (out.finishReason === "length") {
        log?.info({ merchant: features.merchant }, "LLM rationale was cut off at max_tokens; using template");
        return template();
      }
      draft = out.text;
    } catch (err) {
      const kind = err instanceof BreakerOpenError ? "breaker_open" : err instanceof TimeoutError ? "timeout" : (err as Error).name;
      log?.warn({ kind, err: (err as Error).message, merchant: features.merchant }, "LLM rationale failed; using template");
      if (!(err instanceof BreakerOpenError)) deadLetters?.write("llm_failure", { error: kind, message: (err as Error).message, merchant: features.merchant });
      if (client.breaker.state === "open" && !alerted) {
        alerted = true;
        deadLetters?.alert("Ahead agent: LLM circuit breaker is open; rationales use the template.");
      } else if (client.breaker.state === "closed") alerted = false;
      return template();
    }
    const check = checkRationale(draft, decision, features);
    if (!check.ok) {
      log?.info({ why: check.why, merchant: features.merchant }, "LLM rationale failed the number check; using template");
      return template();
    }
    return { text: draft, source: "llm" as const };
  };
}
