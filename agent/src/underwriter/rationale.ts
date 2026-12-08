import { formatUnits } from "viem";
import type { Features } from "./featureFold";
import { ADVANCE_RATE_BPS, type DeclineReason, type Decision, type Terms } from "./policy";

/**
 * The rationale is words around numbers the agent already decided. Its text never changes the terms: an LLM
 * draft is kept only if every number in it is on the allow-list below (and, for an offer, the principal,
 * fee, holdback and term all appear; for a decline, the main reason is named in plain words). Otherwise the
 * template is used.
 */

const tusd = (raw: bigint | string, dp: 2 | 6 = 6, round = false) => {
  const v = BigInt(raw);
  if (dp === 6) return normalise(formatUnits(v, 6));
  const step = 10_000n; // 0.01 tUSD8
  const q = round ? (v + step / 2n) / step : v / step;
  return normalise(formatUnits(q * step, 6));
};
const pct = (bps: number) => normalise((bps / 100).toFixed(2));

/** Strips thousands separators, trailing zeros and a trailing point: "1,049.400" -> "1049.4". */
export function normalise(n: string): string {
  let s = n.replace(/,/g, "");
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  s = s.replace(/^0+(?=\d)/, "");
  return s === "" ? "0" : s;
}

/**
 * Every number in the text, normalised. "30-day" gives 30; "1,200.50" gives 1200.5; "6%" gives 6. Digits glued
 * to a preceding letter or digit are part of a word (the 8 in "tUSD8"), not a number.
 */
export function numbersIn(text: string): string[] {
  return [...text.matchAll(/(?<![A-Za-z0-9.,])(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/g)].map((m) => normalise(m[0]));
}

/** Values shown to the model, formatted the way the text should use them. Only these numbers are allowed. */
export function displayValues(decision: Decision, f: Features) {
  const features = {
    volume_30d_tUSD8: tusd(f.volume30),
    volume_7d_tUSD8: tusd(f.volume7),
    sales_30d: f.count30,
    sales_7d: f.count7,
    distinct_payers_30d: f.payers30,
    top_payer_share_percent: pct(f.topPayerShareBps),
    active_days_30d: f.activeDays30,
    wash_volume_30d_tUSD8: tusd(f.washVolume30),
    wash_share_percent: pct(f.washShareBps),
    organic_volume_30d_tUSD8: tusd(f.organic30),
  };
  const terms =
    decision.decision === "offer"
      ? {
          principal_tUSD8: tusd(decision.terms.principal),
          fee_percent: pct(decision.terms.feeBps),
          fee_bps: decision.terms.feeBps,
          holdback_percent: pct(decision.terms.holdbackBps),
          term_days: decision.terms.termDays,
          total_owed_tUSD8: tusd(decision.terms.totalOwed),
        }
      : null;
  return { features, terms };
}

/** The allow-list: terms, every feature value, the window lengths (7, 30) and the 20% advance rate. */
export function allowList(decision: Decision, f: Features): Set<string> {
  const allowed = new Set<string>(["7", "30", normalise((Number(ADVANCE_RATE_BPS) / 100).toString())]);
  const addTusd = (raw: bigint | string) => {
    allowed.add(tusd(raw));
    allowed.add(tusd(raw, 2));
    allowed.add(tusd(raw, 2, true));
  };
  for (const raw of [f.volume30, f.volume7, f.washVolume30, f.organic30]) addTusd(raw);
  for (const n of [f.count30, f.count7, f.payers30, f.activeDays30]) allowed.add(String(n));
  allowed.add(pct(f.topPayerShareBps));
  allowed.add(pct(f.washShareBps));
  if (decision.decision === "offer") {
    const t = decision.terms;
    addTusd(t.principal);
    addTusd(t.totalOwed);
    allowed.add(pct(t.feeBps));
    allowed.add(String(t.feeBps));
    allowed.add(pct(t.holdbackBps));
    allowed.add(String(t.termDays));
  }
  return allowed;
}

/** Plain-words patterns for each decline reason; a decline's text must match its main reason's pattern. */
export const REASON_WORDS: Record<DeclineReason, RegExp> = {
  written_off: /written[ -]?off|write[ -]?off/i,
  advance_exists: /(existing|active|open|current|outstanding|unpaid)\s+(cash\s+)?advance|advance\s+(is\s+)?(still\s+)?(open|active|outstanding)|already has an advance/i,
  wash_share: /wash|self[- ]?fund|funded (its|their) own|funded (itself|themselves)|own (buyers|customers|addresses)|paid (itself|themselves)|self[- ]?pay/i,
  too_few_sales: /((too )?few|not enough|more|only|insufficient|limited)\b[^.]{0,40}\bsales\b|\bsales\b[^.]{0,40}\b(below|under|short|too few|not enough)\b/i,
  too_few_payers: /((too )?few|not enough|more|only|limited)\b[^.]{0,40}\b(distinct |different |unique )?(payers?|buyers?|customers?)\b/i,
  payer_concentration: /concentrat|(single|one|top|largest)\s+(payer|buyer|customer)|reli(es|ance) on (one|a single|a few)|dependen/i,
  prior_delinquency: /delinquen|late (repayment|payments?)|fell behind/i,
  insufficient_history: /history|active (selling )?days|selling days|track record|days of (sales|selling)/i,
  volume_too_low: /(volume|sales value|turnover)\b[\s\S]{0,60}?\b(low|small|too little|not enough)|\b(low|small|limited)\b[\s\S]{0,20}?\bvolume/i,
  pool_capacity: /pool|liquidity|capacity|lending limit|funds available|available (funds|cash)/i,
};

export type CheckResult = { ok: true } | { ok: false; why: string };

/** The number check. */
export function checkRationale(text: string, decision: Decision, f: Features): CheckResult {
  if (text.trim().length === 0) return { ok: false, why: "empty" };
  const allowed = allowList(decision, f);
  const found = numbersIn(text);
  const stray = found.filter((n) => !allowed.has(n));
  if (stray.length > 0) return { ok: false, why: `numbers not allowed: ${[...new Set(stray)].join(", ")}` };
  const has = new Set(found);
  if (decision.decision === "offer") {
    const t = decision.terms;
    const need: [string, string[]][] = [
      ["principal", [tusd(t.principal), tusd(t.principal, 2), tusd(t.principal, 2, true)]],
      ["fee", [pct(t.feeBps), String(t.feeBps)]],
      ["holdback", [pct(t.holdbackBps)]],
      ["term", [String(t.termDays)]],
    ];
    const missing = need.filter(([, forms]) => !forms.some((x) => has.has(x))).map(([name]) => name);
    if (missing.length > 0) return { ok: false, why: `missing: ${missing.join(", ")}` };
    return { ok: true };
  }
  const main = decision.reasons[0]!;
  if (!REASON_WORDS[main].test(text)) return { ok: false, why: `does not name the main reason (${main})` };
  return { ok: true };
}

const REASON_SENTENCE: Record<DeclineReason, (v: ReturnType<typeof displayValues>["features"]) => string> = {
  written_off: () => "an earlier advance to this merchant was written off, so it cannot get another one",
  advance_exists: () => "the merchant already has an open advance, which has to be repaid first",
  wash_share: (v) => `${v.wash_share_percent}% of the last 30 days' sales volume came from buyers the merchant funded itself or from its own addresses (wash trading)`,
  too_few_sales: (v) => `there are too few sales in the last 30 days (${v.sales_30d}) to underwrite`,
  too_few_payers: (v) => `the sales come from too few distinct buyers (${v.distinct_payers_30d} in the last 30 days)`,
  payer_concentration: (v) => `one buyer accounts for ${v.top_payer_share_percent}% of the last 30 days' volume, which is too concentrated`,
  prior_delinquency: () => "a past advance went delinquent, which lowers the merchant's tier below the lowest one",
  insufficient_history: (v) => `the sales history is too short: ${v.active_days_30d} active selling days in the last 30 days`,
  volume_too_low: (v) => `the organic sales volume (${v.organic_volume_30d_tUSD8} tUSD8 over 30 days) is too low for a minimum advance`,
  pool_capacity: () => "the lending pool does not have enough capacity for a minimum advance right now",
};

/** The fallback rationale. Uses only allowed numbers and always names the main reason. */
export function templateRationale(decision: Decision, f: Features): string {
  const { features: v, terms } = displayValues(decision, f);
  if (decision.decision === "decline") {
    const s = REASON_SENTENCE[decision.reasons[0]!](v);
    return `Declined: ${s}.`;
  }
  const t = terms!;
  return (
    `Approved at tier ${decision.tier}: an advance of ${t.principal_tUSD8} tUSD8 with a ${t.fee_percent}% fee ` +
    `(${t.total_owed_tUSD8} tUSD8 owed in total), repaid by a ${t.holdback_percent}% holdback on each sale, over ${t.term_days} days. ` +
    `In the last 30 days the merchant made ${v.sales_30d} sales to ${v.distinct_payers_30d} buyers on ${v.active_days_30d} active days, ` +
    `with ${v.organic_volume_30d_tUSD8} tUSD8 of organic volume; the advance is sized from 20% of that volume, within the pool's limits.`
  );
}

/** The model's instructions. The user message carries only the decision, features and terms as JSON. */
export const SYSTEM_PROMPT = [
  "You explain a credit decision for a small online merchant in plain English, in 2 to 4 sentences.",
  "The decision and every number are already final; you only explain them.",
  "Use only numbers that appear in the JSON, written exactly as they appear there (tUSD8 amounts as given, percentages with %).",
  "Do not write any other number: no dates, no thresholds, no calculations, no rounding of your own.",
  "For an approval, state the principal, the fee, the holdback and the term.",
  "For a decline, say the main reason in plain words first. Never invent advice or promises.",
].join(" ");

export function promptInput(decision: Decision, f: Features): string {
  const { features, terms } = displayValues(decision, f);
  return JSON.stringify({
    decision: decision.decision,
    main_decline_reason: decision.decision === "decline" ? decision.reasons[0] : null,
    all_decline_reasons: decision.decision === "decline" ? decision.reasons : [],
    tier: decision.tier ?? null,
    terms,
    features,
    windows_days: [7, 30],
    advance_rate_percent: 20,
  });
}

export type { Terms };
