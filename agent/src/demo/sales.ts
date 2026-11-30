// pnpm --filter agent demo:sales --merchant good|wash --count N [--min 0.02] [--max 0.08] --run <label>
//                                [--network fork|local|aevum] [--yes] [--via-api <url>]
// Gasless sales: each buyer signs an EIP-3009 ReceiveWithAuthorization with the checkout-bound nonce and the
// relayer submits payWithAuthorization (or, with --via-api, the web relayer does). orderId is
// keccak256(run label, index), so re-running a label skips paid orders. At most 100 per run, 1 per second.
import { parseArgs } from "node:util";
import { sellFor } from "./lib/actions";
import { cli, connect, parseNetwork, UsageError } from "./lib/common";
import { SalesUsageError, validateSalesOptions } from "./lib/sales";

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
  const summary = await sellFor(ctx, values.merchant, opts, values["via-api"]);
  if (summary.failed.length > 0) process.exitCode = 1;
});
