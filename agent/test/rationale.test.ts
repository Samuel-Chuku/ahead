import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Features } from "../src/underwriter/features";
import { DeadLetters, NearAiClient, rationaleWriter, type FetchFn } from "../src/underwriter/llm";
import { decide, DECLINE_REASONS, type DeclineReason, type Decision, type PoolState } from "../src/underwriter/policy";
import { checkRationale, numbersIn, REASON_WORDS, templateRationale } from "../src/underwriter/rationale";

const usd = (s: string) => BigInt(Math.round(Number(s) * 1e6));
function feat(over: Partial<Features> = {}): Features {
  return {
    merchant: "0x0000000000000000000000000000000000000111",
    asOfTime: 1_800_000_000, asOfBlock: 4_531_500,
    volume30: "4950000", volume7: "1320000", count30: 45, count7: 12, payers30: 6, topPayerShareBps: 1_667,
    activeDays30: 9, washVolume30: "0", washShareBps: 0, organic30: "4950000", writtenOff: false, delinquentThenClosed: false,
    ...over,
  };
}
const pool: PoolState = {
  limits: { maxPerMerchant: usd("1.5"), maxExposure: usd("2.5"), dailyCap: usd("2"), minFeeBps: 300, maxFeeBps: 1200, minHoldbackBps: 500, maxHoldbackBps: 2500, minTermDays: 7, maxTermDays: 90 },
  idleCash: usd("2.5"), outstandingPrincipal: 0n, dailyOriginatedToday: 0n, advanceStatus: 0,
};
// Tier A: principal 0.99, fee 6% (600 bps) = 0.0594, total 1.0494, holdback 10%, 60 days.
const offer = (f = feat()) => decide(f, pool) as Extract<Decision, { decision: "offer" }>;
const decline = (reason: DeclineReason): Decision => ({ decision: "decline", reasons: [reason] });

const GOOD =
  "Approved at tier A: an advance of 0.99 tUSD8 at a 6% fee (1.0494 tUSD8 owed in total), repaid by a 10% holdback over 60 days. " +
  "The merchant made 45 sales to 6 buyers on 9 active days in the last 30 days.";

describe("Number check", () => {
  it("valid text in any of the allowed formats passes", () => {
    const d = offer();
    expect(checkRationale(GOOD, d, feat())).toEqual({ ok: true });
    // 6 decimals, the fee in bps, and trailing zeros
    expect(checkRationale("Offer: 0.990000 tUSD8, fee 600 bps, holdback 10.00%, term 60 days, 1.049400 owed.", d, feat())).toEqual({ ok: true });
    // 2 decimals (rounded total owed 1.05) and thousands separators on a large feature value
    const big = feat({ count30: 1200, activeDays30: 20 });
    expect(checkRationale("0.99 tUSD8 at 6%, 10% holdback, 60 days, 1.05 owed; 1,200 sales over the 7 and 30 day windows, sized at 20% of volume.", offer(big), big)).toEqual({ ok: true });
    // 2 decimals rounded down: total owed 1.0494 may also be written 1.04
    expect(checkRationale("0.99 tUSD8 at 6% with a 10% holdback for 60 days; about 1.04 tUSD8 owed.", offer(), feat())).toEqual({ ok: true });
  });

  it("text with an extra number is replaced by the template", () => {
    const r = checkRationale(GOOD + " Repayment should take about 45 to 50 days.", offer(), feat());
    expect(r).toEqual({ ok: false, why: "numbers not allowed: 50" });
  });

  it("text with a missing principal is replaced by the template", () => {
    const r = checkRationale("Approved at a 6% fee with a 10% holdback over 60 days.", offer(), feat());
    expect(r).toEqual({ ok: false, why: "missing: principal" });
  });

  it("text with a wrong fee is replaced by the template", () => {
    // 7 is allowed (a window length), so the stray-number rule does not catch it; the missing fee does.
    const r = checkRationale("An advance of 0.99 tUSD8 at a 7% fee with a 10% holdback over 60 days.", offer(), feat());
    expect(r).toEqual({ ok: false, why: "missing: fee" });
    expect(checkRationale("An advance of 0.99 tUSD8 at a 6.5% fee, 10% holdback, 60 days.", offer(), feat()).ok).toBe(false);
  });

  it("a decline must name its main reason in plain words", () => {
    const d: Decision = { decision: "decline", reasons: ["wash_share", "too_few_payers"] };
    const f = feat({ washShareBps: 10_000, washVolume30: "4950000", organic30: "0" });
    expect(checkRationale("Declined: 100% of volume came from buyers the merchant funded itself.", d, f).ok).toBe(true);
    expect(checkRationale("Declined because there are too few buyers.", d, f)).toEqual({ ok: false, why: "does not name the main reason (wash_share)" });
  });

  it("the token name and words are not numbers; ordinary numbers are found and normalised", () => {
    expect(numbersIn("0.99 tUSD8 over 30-day, 6% and 1,049.400 and 0x12ab")).toEqual(["0.99", "30", "6", "1049.4", "0"]);
  });

  it("the template passes its own check for an offer and for every decline reason", () => {
    expect(checkRationale(templateRationale(offer(), feat()), offer(), feat())).toEqual({ ok: true });
    for (const r of DECLINE_REASONS) {
      const t = templateRationale(decline(r), feat());
      expect(checkRationale(t, decline(r), feat()), `${r}: ${t}`).toEqual({ ok: true });
      expect(REASON_WORDS[r].test(t)).toBe(true);
    }
  });
});

/** A fetch that answers with `text`, fails with a status, or never answers. */
function fakeFetch(mode: { text?: string; status?: number; hang?: boolean; finishReason?: string }) {
  return vi.fn<FetchFn>(async (_url, init) => {
    if (mode.hang) return new Promise<Response>((_r, rej) => init.signal?.addEventListener("abort", () => rej(new Error("aborted"))));
    if (mode.status) return new Response("err", { status: mode.status });
    return new Response(JSON.stringify({ choices: [{ message: { content: mode.text }, finish_reason: mode.finishReason ?? "stop" }] }), { status: 200 });
  });
}
const client = (f: FetchFn, o: Partial<ConstructorParameters<typeof NearAiClient>[0]> = {}) =>
  new NearAiClient({ apiKey: "test-key", model: "m", timeoutMs: 50, ...o }, f);

describe("LLM failure", () => {
  it("a valid draft is kept (source llm); a draft that fails the check gets the template", async () => {
    const ok = await rationaleWriter(client(fakeFetch({ text: GOOD })))({ decision: offer(), features: feat() });
    expect(ok).toEqual({ text: GOOD, source: "llm" });
    const bad = await rationaleWriter(client(fakeFetch({ text: GOOD + " Pay back by 2027." })))({ decision: offer(), features: feat() });
    expect(bad).toEqual({ text: templateRationale(offer(), feat()), source: "template" });
  });

  it("a draft cut off at the token limit gets the template, even when every required number is in it", async () => {
    // Passes the number check on its own, but the provider says it stopped at max_tokens.
    const cut = "Approved at tier A: an advance of 0.99 tUSD8 at a 6% fee, a 10% holdback and a 60-day term. The merchant made 45 sa";
    expect(checkRationale(cut, offer(), feat())).toEqual({ ok: true });
    const r = await rationaleWriter(client(fakeFetch({ text: cut, finishReason: "length" })))({ decision: offer(), features: feat() });
    expect(r).toEqual({ text: templateRationale(offer(), feat()), source: "template" });
    const whole = await rationaleWriter(client(fakeFetch({ text: GOOD, finishReason: "stop" })))({ decision: offer(), features: feat() });
    expect(whole.source).toBe("llm");
  });

  it("timeout: the template, after one retry, and a dead letter", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ahead-dl-"));
    const f = fakeFetch({ hang: true });
    const w = rationaleWriter(client(f), new DeadLetters(join(dir, "errors.jsonl"), undefined));
    const r = await w({ decision: offer(), features: feat() });
    expect(r.source).toBe("template");
    expect(f).toHaveBeenCalledTimes(2);
    const dl = readFileSync(join(dir, "errors.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(dl).toHaveLength(1);
    expect(dl[0]).toMatchObject({ kind: "llm_failure", merchant: feat().merchant });
    expect(JSON.stringify(dl)).not.toContain("test-key");
  });

  it("5xx: the template, after one retry", async () => {
    const f = fakeFetch({ status: 503 });
    const r = await rationaleWriter(client(f))({ decision: offer(), features: feat() });
    expect(r.source).toBe("template");
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("open breaker: 3 failures open it, then no call is made until the 120 s cool-down", async () => {
    vi.useFakeTimers();
    try {
      const f = fakeFetch({ status: 500 });
      const c = client(f, { retries: 0 });
      const w = rationaleWriter(c);
      for (let i = 0; i < 3; i++) await w({ decision: offer(), features: feat() });
      expect(c.breaker.state).toBe("open");
      expect(f).toHaveBeenCalledTimes(3);
      expect((await w({ decision: offer(), features: feat() })).source).toBe("template");
      expect(f).toHaveBeenCalledTimes(3);
      vi.advanceTimersByTime(120_000);
      await w({ decision: offer(), features: feat() });
      expect(f).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the daily limit (200 calls) gives the template without a call", async () => {
    const f = fakeFetch({ text: GOOD });
    const c = client(f, { dailyLimit: 2 });
    const w = rationaleWriter(c);
    await w({ decision: offer(), features: feat() });
    await w({ decision: offer(), features: feat() });
    expect((await w({ decision: offer(), features: feat() })).source).toBe("template");
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("no client configured: always the template, no call", async () => {
    expect((await rationaleWriter(undefined)({ decision: offer(), features: feat() })).source).toBe("template");
  });

  it("the request uses max_tokens 1000, the model, a Bearer key, and only features and terms as JSON", async () => {
    const f = fakeFetch({ text: GOOD });
    await rationaleWriter(client(f, { model: "some-model" }))({ decision: offer(), features: feat() });
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("https://cloud-api.near.ai/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer test-key");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ model: "some-model", max_tokens: 1000 });
    expect(body).not.toHaveProperty("max_completion_tokens");
    const user = JSON.parse(body.messages[1].content);
    expect(Object.keys(user).sort()).toEqual(["advance_rate_percent", "all_decline_reasons", "decision", "features", "main_decline_reason", "terms", "tier", "windows_days"]);
    expect(user.terms).toMatchObject({ principal_tUSD8: "0.99", fee_percent: "6", holdback_percent: "10", term_days: 60 });
  });
});
