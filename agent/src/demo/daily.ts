// pnpm --filter agent demo:daily --network fork|local|aevum [--yes] [--count 8-12] [--min 0.02] [--max 0.08]
// One command a day (Phase 3 brief, Chunk 0): merchant-good sales with run label good-<UTC date>-a (a second
// run the same UTC day uses -b, then -c …), then demo:recycle. Count defaults to a random 8–12.
// Same caps as demo:sales: at most 100 sales, 1 per second, buyers short of the amount are skipped.
import { parseArgs } from "node:util";
import { dailyLabel, recycle, sellFor, utcDate } from "./lib/actions";
import { cli, connect, orderPaid, parseNetwork, UsageError } from "./lib/common";
import { SalesUsageError, validateSalesOptions } from "./lib/sales";

cli(async () => {
  const { values } = parseArgs({
    options: {
      network: { type: "string" },
      yes: { type: "boolean", default: false },
      count: { type: "string" },
      min: { type: "string", default: "0.02" },
      max: { type: "string", default: "0.08" },
    },
  });
  const count = values.count === undefined ? 8 + Math.floor(Math.random() * 5) : Number(values.count);
  const opts = { count, min: values.min!, max: values.max!, run: "daily" };
  try {
    validateSalesOptions(opts); // before touching the chain or the wallet file
  } catch (e) {
    if (e instanceof SalesUsageError) throw new UsageError(e.message);
    throw e;
  }

  const ctx = await connect(parseNetwork(values.network), { yes: values.yes });
  const merchant = ctx.address("merchant-good");
  const run = await dailyLabel((id) => orderPaid(ctx, merchant, id), utcDate());
  const summary = await sellFor(ctx, "good", { ...opts, run });
  console.log("\nRecycle:");
  await recycle(ctx);
  if (summary.failed.length > 0) process.exitCode = 1;
});
