import { aheadCheckoutAbi } from "@aevum-kit/aevum";
import type { Hex } from "viem";
import { assertCanWrite, balanceOf, fmt, legacyFees, orderPaid, sendToken, usd, waitOk, walletFor, type Ctx } from "./common";
import { BUYER_TUSD8, spreadEvenly } from "./plan";
import { orderIdFor, runSales, type PayArgs, type SalesChain, type SalesOptions, type SalesSummary } from "./sales";
import { GOOD_BUYERS, WASH_BUYERS } from "./wallets";

/** The relayer submits payWithAuthorization and waits for the receipt (≤ 30 s), checking orderPaid on a timeout. */
function directSubmit(ctx: Ctx): SalesChain["submit"] {
  const relayer = walletFor(ctx, "relayer");
  return async (a: PayArgs) => {
    const hash = await relayer.writeContract({
      address: ctx.checkout,
      abi: aheadCheckoutAbi,
      functionName: "payWithAuthorization",
      args: [a.merchant, a.orderId, a.from, a.amount, a.validAfter, a.validBefore, a.v, a.r, a.s],
      ...(await legacyFees(ctx)),
    });
    try {
      await waitOk(ctx, hash);
    } catch (e) {
      // Receipt wait timed out or reverted: the order may still have gone through (design doc Section 6).
      if (await orderPaid(ctx, a.merchant, a.orderId)) return hash;
      throw e;
    }
    return hash;
  };
}

/** Posts the signed authorization to the web relayer (Phase 4). Not exercised by tests yet. */
function apiSubmit(url: string): SalesChain["submit"] {
  return async (a: PayArgs) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...a, amount: a.amount.toString(), validAfter: a.validAfter.toString(), validBefore: a.validBefore.toString() }),
      signal: AbortSignal.timeout(40_000),
    });
    const body = (await res.json().catch(() => ({}))) as { txHash?: Hex; error?: string };
    if (!res.ok || !body.txHash) throw new Error(`relayer ${res.status}: ${body.error ?? "no txHash"}`);
    return body.txHash;
  };
}

/** Gasless sales for merchant-good (buyer-1..6) or merchant-wash (wash-buyer-1..2). Prints a summary. */
export async function sellFor(
  ctx: Ctx,
  kind: "good" | "wash",
  opts: SalesOptions,
  via?: string,
  log: (line: string) => void = console.log,
): Promise<SalesSummary> {
  assertCanWrite(ctx, "demo:sales");
  const merchant = ctx.address(kind === "good" ? "merchant-good" : "merchant-wash");
  const buyers = (kind === "good" ? GOOD_BUYERS : WASH_BUYERS).map((n) => ctx.account(n));
  log(`${opts.count} sales for merchant-${kind} ${merchant}, run "${opts.run}", via ${via ?? "relayer (direct)"}`);
  const summary = await runSales(opts, {
    chain: {
      chainId: ctx.chainId,
      token: ctx.token,
      checkout: ctx.checkout,
      orderPaid: (m, id) => orderPaid(ctx, m, id),
      balanceOf: (who) => balanceOf(ctx, who),
      submit: via ? apiSubmit(via) : directSubmit(ctx),
      chainTime: async () => Number((await ctx.pub.getBlock({ blockTag: "latest" })).timestamp),
    },
    merchant,
    buyers,
    log: (l) => log(`  ${l}`),
  });
  log(`\nmade ${summary.made.length}, skipped ${summary.skipped.length}, failed ${summary.failed.length}`);
  for (const s of summary.made) log(`  made    #${s.index} ${s.amount} tUSD8  ${s.txHash}`);
  for (const s of summary.skipped) log(`  skipped #${s.index} ${s.reason}`);
  for (const s of summary.failed) log(`  failed  #${s.index} ${s.reason}`);
  return summary;
}

/**
 * Two-hop recycle (design doc Section 18): sweep merchant-good's tUSD8 to treasury, then treasury brings the
 * buyers up to an even level (at most 0.3 each), poorest first, so sales keep spreading across all six payers.
 */
export async function recycle(ctx: Ctx, log: (line: string) => void = console.log): Promise<void> {
  const bal = await balanceOf(ctx, ctx.address("merchant-good"));
  if (bal > 0n) {
    const hash = await sendToken(ctx, "merchant-good", ctx.address("treasury"), bal);
    log(`  merchant-good -> treasury: ${fmt(bal)} tUSD8  ${hash}`);
  } else {
    log("  merchant-good has nothing to sweep");
  }
  const treasury = await balanceOf(ctx, ctx.address("treasury"));
  const buyers = await Promise.all(GOOD_BUYERS.map(async (to) => ({ to, balance: await balanceOf(ctx, ctx.address(to)) })));
  const plan = spreadEvenly(treasury, buyers, usd(BUYER_TUSD8));
  if (plan.length === 0) log("  buyers already level (or treasury is empty)");
  for (const p of plan) {
    const hash = await sendToken(ctx, "treasury", ctx.address(p.to), p.amount);
    log(`  treasury -> ${p.to}: ${fmt(p.amount)} tUSD8  ${hash}`);
  }
}

/** The UTC date as YYYY-MM-DD. */
export function utcDate(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/**
 * Today's run label: good-<UTC date>-a, or the next letter if a run with that label has already started
 * (its first order is paid). Checks at most 26 labels.
 */
export async function dailyLabel(isPaid: (orderId: Hex) => Promise<boolean>, date: string): Promise<string> {
  for (let i = 0; i < 26; i++) {
    const label = `good-${date}-${String.fromCharCode(97 + i)}`;
    if (!(await isPaid(orderIdFor(label, 0)))) return label;
  }
  throw new Error(`all 26 daily labels for ${date} are used`);
}
