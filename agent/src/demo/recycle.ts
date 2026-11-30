// pnpm --filter agent demo:recycle --network fork|local|aevum [--yes]
// Two-hop recycle (design doc Section 18): sweep merchant-good's tUSD8 to treasury, then treasury tops the
// buyers up evenly (at most 0.3 each). The treasury sits between merchant and buyers, so no one-hop edge appears.
import { parseArgs } from "node:util";
import { recycle } from "./lib/actions";
import { cli, connect, parseNetwork } from "./lib/common";

cli(async () => {
  const { values } = parseArgs({ options: { network: { type: "string" }, yes: { type: "boolean", default: false } } });
  const ctx = await connect(parseNetwork(values.network), { yes: values.yes });
  await recycle(ctx);
});
