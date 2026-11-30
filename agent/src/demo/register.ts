// pnpm --filter agent demo:register --network fork|local|aevum [--yes]
// Registers merchant-good and merchant-wash on the checkout, each paid out to itself. Skips one already registered.
import { aheadCheckoutAbi } from "@aevum-kit/aevum";
import { parseArgs } from "node:util";
import { assertCanWrite, cli, connect, legacyFees, parseNetwork, waitOk, walletFor } from "./lib/common";
import type { WalletName } from "./lib/wallets";

cli(async () => {
  const { values } = parseArgs({ options: { network: { type: "string" }, yes: { type: "boolean", default: false } } });
  const ctx = await connect(parseNetwork(values.network), { yes: values.yes });
  for (const name of ["merchant-good", "merchant-wash"] as WalletName[]) {
    const merchant = ctx.address(name);
    const registered = await ctx.pub.readContract({
      address: ctx.checkout,
      abi: aheadCheckoutAbi,
      functionName: "isRegistered",
      args: [merchant],
    });
    if (registered) {
      console.log(`  ${name} ${merchant}: already registered`);
      continue;
    }
    assertCanWrite(ctx, "registerMerchant");
    const hash = await walletFor(ctx, name).writeContract({
      address: ctx.checkout,
      abi: aheadCheckoutAbi,
      functionName: "registerMerchant",
      args: [merchant],
      ...(await legacyFees(ctx)),
    });
    await waitOk(ctx, hash);
    console.log(`  ${name} ${merchant}: registered  ${hash}`);
  }
});
