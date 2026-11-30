// pnpm --filter agent demo:wash-setup --network fork|local|aevum [--yes]
// merchant-wash funds its own two buyers directly (0.25 tUSD8 each), which is the one-hop pattern
// the underwriter must decline.
import { parseArgs } from "node:util";
import { cli, connect, parseNetwork, topUp, usd } from "./lib/common";
import { WASH_BUYER_TUSD8 } from "./lib/plan";
import { WASH_BUYERS } from "./lib/wallets";

cli(async () => {
  const { values } = parseArgs({ options: { network: { type: "string" }, yes: { type: "boolean", default: false } } });
  const ctx = await connect(parseNetwork(values.network), { yes: values.yes });
  await topUp(ctx, "merchant-wash", WASH_BUYERS, usd(WASH_BUYER_TUSD8));
});
