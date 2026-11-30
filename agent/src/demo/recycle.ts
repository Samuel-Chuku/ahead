// pnpm --filter agent demo:recycle --network fork|local|aevum [--yes]
// Two-hop recycle (design doc Section 18): sweep merchant-good's tUSD8 to treasury, then treasury tops
// each buyer back up to 0.3 tUSD8. The treasury sits between merchant and buyers, so no one-hop edge appears.
import { parseArgs } from "node:util";
import { balanceOf, cli, connect, fmt, parseNetwork, sendToken, topUp, usd } from "./lib/common";
import { GOOD_BUYERS } from "./lib/wallets";
import { BUYER_TUSD8 } from "./lib/plan";

cli(async () => {
  const { values } = parseArgs({ options: { network: { type: "string" }, yes: { type: "boolean", default: false } } });
  const ctx = await connect(parseNetwork(values.network), { yes: values.yes });
  const bal = await balanceOf(ctx, ctx.address("merchant-good"));
  if (bal > 0n) {
    const hash = await sendToken(ctx, "merchant-good", ctx.address("treasury"), bal);
    console.log(`  merchant-good -> treasury: ${fmt(bal)} tUSD8  ${hash}`);
  } else {
    console.log("  merchant-good has nothing to sweep");
  }
  await topUp(ctx, "treasury", GOOD_BUYERS, usd(BUYER_TUSD8));
});
