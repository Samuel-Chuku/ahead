import { getAddress } from "viem";

/**
 * Every amount, percentage, address, hash, block number and time on screen goes through here. Nothing else
 * formats an amount.
 *
 * Amounts are raw tUSD8 units (6 decimals) as bigints. Which way an amount rounds depends on what it is:
 *   - money that came back or is held (repaid, holdback, balances, pool figures) rounds DOWN
 *   - money owed (total owed, remaining) rounds UP
 * so the screen never shows more returned, or less owed, than the chain records. Tooltips show the exact
 * 6-decimal value.
 */

export const TOKEN_DECIMALS = 6;
export const UNIT = "tUSD8";

/** Decimal places by where the amount appears. */
export const PLACES = {
  /** Headline numbers and buttons: `0.40 of 1.06 tUSD8`, `Accept 1.08 tUSD8`. */
  headline: 2,
  /** Ledger rows, the BACK chip and the meter footnote: `+0.0080`. */
  ledger: 4,
  /** Tooltips: the exact on-chain value. */
  exact: 6,
} as const;
export type Place = keyof typeof PLACES;

const SCALE = 10n ** BigInt(TOKEN_DECIMALS);

function group(int: bigint): string {
  return int.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** `raw` at `places` decimals, rounded toward zero ("down") or away from it ("up"). Never negative input. */
export function units(raw: bigint, places: number, dir: "down" | "up"): string {
  if (raw < 0n) throw new RangeError("amounts are never negative");
  if (places < 0 || places > TOKEN_DECIMALS) throw new RangeError(`places must be 0 to ${TOKEN_DECIMALS}`);
  const step = 10n ** BigInt(TOKEN_DECIMALS - places);
  const scaled = dir === "down" ? raw / step : (raw + step - 1n) / step;
  const base = 10n ** BigInt(places);
  const int = scaled / base;
  if (places === 0) return group(int);
  const frac = (scaled % base).toString().padStart(places, "0");
  return `${group(int)}.${frac}`;
}

/** Money that came back or is held: repaid, holdback, balances, pool figures. Rounds down. */
export const back = (raw: bigint, place: Place) => units(raw, PLACES[place], "down");

/**
 * A headline figure that never reads 0.00 while something is there: under 0.01, the ledger's 4 places
 * (`0.0096`, not `0.00`). Zero stays `0.00`.
 */
export const backVisible = (raw: bigint) =>
  back(raw, raw > 0n && raw < SCALE / 10n ** BigInt(PLACES.headline) ? "ledger" : "headline");

/** Money owed: total owed, remaining. Rounds up. */
export const owed = (raw: bigint, place: Place) => units(raw, PLACES[place], "up");

/** The exact on-chain value, 6 decimals, for tooltips. */
export const exact = (raw: bigint) => units(raw, TOKEN_DECIMALS, "down");

/** With the unit: `1.06 tUSD8`. */
export const withUnit = (s: string) => `${s} ${UNIT}`;

/** Whole-token amount to raw units, for fixtures and inputs: `parseUnits6("0.008")` → 8000n. */
export function parseUnits6(s: string): bigint {
  const m = /^(\d+)(?:\.(\d{0,6}))?$/.exec(s.trim());
  if (!m) throw new RangeError(`not an amount: ${s}`);
  return BigInt(m[1]!) * SCALE + BigInt((m[2] ?? "").padEnd(TOKEN_DECIMALS, "0"));
}

/**
 * `part` as a percentage of `whole`, rounded down, so `100%` appears only when part equals whole (the advance
 * is closed). No decimals from 10% up; one decimal under 10% (`8.5%`).
 */
export function percent(part: bigint, whole: bigint): string {
  if (whole <= 0n) return "0%";
  const tenths = (part * 1000n) / whole; // rounded down
  return pctFromTenths(tenths);
}

/** Basis points as a percentage, rounded down by the same rule: 600 → `6%`, 850 → `8.5%`, 1000 → `10%`. */
export function bpsPercent(bps: number): string {
  return pctFromTenths(BigInt(Math.floor(bps / 10)));
}

function pctFromTenths(tenths: bigint): string {
  if (tenths >= 100n) return `${tenths / 10n}%`;
  const whole = tenths / 10n;
  const tenth = tenths % 10n;
  return tenth === 0n ? `${whole}%` : `${whole}.${tenth}%`;
}

/** The one short form of an address: checksummed, first 4 and last 4 hex characters. `0x4B11…37c2`. */
export function shortAddress(a: string): string {
  const c = getAddress(a);
  return `${c.slice(0, 6)}…${c.slice(-4)}`;
}

/** A hash, lowercase: `0x9f3a…c21e`. */
export function shortHash(h: string): string {
  const l = h.toLowerCase();
  return `${l.slice(0, 6)}…${l.slice(-4)}`;
}

/** An order ID as rows show it: `7c1e…` (first 4 hex characters, lowercase). */
export function shortOrder(orderId: string): string {
  return `${orderId.toLowerCase().replace(/^0x/, "").slice(0, 4)}…`;
}

/** `4,531,980`. */
export const blockNumber = (n: number | bigint) => group(BigInt(n));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Times and dates are UTC, the same days the active-days calendar counts. */
const utc = (unix: number) => new Date(unix * 1000);

/** `14:02:31` (UTC). */
export function clock(unix: number): string {
  return utc(unix).toISOString().slice(11, 19);
}

/** `1 Dec` (UTC). Labels uppercase it in CSS. */
export function dayMonth(unix: number): string {
  const d = utc(unix);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** `Tue 1 Dec` (UTC), for the date row above a day's ledger rows. */
export function weekdayDayMonth(unix: number): string {
  return `${DAYS[utc(unix).getUTCDay()]} ${dayMonth(unix)}`;
}

/** A countdown in minutes and seconds, `42:10`; hours when needed, `1:02:05`. Never negative. */
export function countdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
