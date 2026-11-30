// pnpm --filter agent demo:sales --merchant good|wash --count N [--min 0.02] [--max 0.08] --run <label>
//                                [--network fork|local|aevum] [--yes] [--via-api <url>]
// Gasless sales: each buyer signs an EIP-3009 ReceiveWithAuthorization with the checkout-bound nonce and the
// relayer submits payWithAuthorization (or, with --via-api, the web relayer does). orderId is
// keccak256(run label, index), so re-running a label skips paid orders. At most 100 per run, 1 per second.
import { aheadCheckoutAbi } from "@aevum-kit/aevum";
import { parseArgs } from "node:util";
import type { Hex } from "viem";
import { assertCanWrite, balanceOf, cli, connect, legacyFees, orderPaid, parseNetwork, UsageError, waitOk, walletFor, type Ctx } from "./lib/common";
import { runSales, SalesUsageError, validateSalesOptions, type PayArgs, type SalesChain } from "./lib/sales";
import { GOOD_BUYERS, WASH_BUYERS } from "./lib/wallets";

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

/** Posts the signed authorization to the web relayer (Phase 4). Not exercised by tests in this phase. */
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

cli(async () => {
  const { values } = parseArgs({
    options: {
      merchant: { type: "string" },
      count: { type: "string" },
      min: { type: "string", default: "0.02" },
      max: { type: "string", default: "0.08" },
      run: { type: "string" },
      network: { type: "string" },
      yes: { type: "boolean", default: false },
      "via-api": { type: "string" },
    },
  });
  if (values.merchant !== "good" && values.merchant !== "wash") throw new UsageError("--merchant must be good or wash");
  const opts = { count: Number(values.count), min: values.min!, max: values.max!, run: values.run ?? "" };
  try {
    validateSalesOptions(opts); // before touching the chain or the wallet file
  } catch (e) {
    if (e instanceof SalesUsageError) throw new UsageError(e.message);
    throw e;
  }

  const ctx = await connect(parseNetwork(values.network), { yes: values.yes });
  assertCanWrite(ctx, "demo:sales");
  const merchant = ctx.address(values.merchant === "good" ? "merchant-good" : "merchant-wash");
  const buyers = (values.merchant === "good" ? GOOD_BUYERS : WASH_BUYERS).map((n) => ctx.account(n));
  const via = values["via-api"];
  console.log(`${opts.count} sales for merchant-${values.merchant} ${merchant}, run "${opts.run}", via ${via ?? "relayer (direct)"}`);

  const summary = await runSales(opts, {
    chain: {
      chainId: ctx.chainId,
      token: ctx.token,
      checkout: ctx.checkout,
      orderPaid: (m, id) => orderPaid(ctx, m, id),
      balanceOf: (who) => balanceOf(ctx, who),
      submit: via ? apiSubmit(via) : directSubmit(ctx),
    },
    merchant,
    buyers,
    log: (l) => console.log(`  ${l}`),
  });

  console.log(`\nmade ${summary.made.length}, skipped ${summary.skipped.length}, failed ${summary.failed.length}`);
  for (const s of summary.made) console.log(`  made    #${s.index} ${s.amount} tUSD8  ${s.txHash}`);
  for (const s of summary.skipped) console.log(`  skipped #${s.index} ${s.reason}`);
  for (const s of summary.failed) console.log(`  failed  #${s.index} ${s.reason}`);
  if (summary.failed.length > 0) process.exitCode = 1;
});
