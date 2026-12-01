// pnpm --filter agent demo:deposit --network fork|local|aevum [--amount 2.5] [--yes]
// The lender deposits tUSD8 into the pool from the wallet file (the key never goes on a command line).
// Default amount: the lender's whole tUSD8 balance, so re-running after a deposit sends nothing.
// Approves exactly the amount, then deposits it. On Aevum it prints the plan and needs --yes.
import { aheadPoolAbi, erc20Abi } from "@aevum-kit/aevum";
import { parseArgs } from "node:util";
import { assertCanWrite, balanceOf, cli, connect, fmt, legacyFees, parseNetwork, usd, UsageError, waitOk, walletFor } from "./lib/common";

cli(async () => {
  const { values } = parseArgs({
    options: { network: { type: "string" }, amount: { type: "string" }, yes: { type: "boolean", default: false } },
  });
  let wanted: bigint | undefined;
  if (values.amount !== undefined) {
    try {
      wanted = usd(values.amount);
    } catch {
      throw new UsageError(`--amount must be a tUSD8 amount (got ${values.amount})`);
    }
    if (wanted <= 0n) throw new UsageError("--amount must be more than 0");
  }

  const network = parseNetwork(values.network);
  const ctx = await connect(network, { yes: values.yes });
  const lender = ctx.address("lender");
  const pool = ctx.pool;
  const read = <T>(functionName: string, args: unknown[] = []) =>
    ctx.pub.readContract({ address: pool, abi: aheadPoolAbi, functionName, args } as never) as Promise<T>;

  const [balance, idleBefore, sharesBefore, paused] = await Promise.all([
    balanceOf(ctx, lender),
    read<bigint>("idleCash"),
    read<bigint>("sharesOf", [lender]),
    read<boolean>("paused"),
  ]);
  const amount = wanted ?? balance;
  console.log(`Network ${network} (chain ${ctx.chainId}), pool ${pool}`);
  console.log(`  lender ${lender}: ${fmt(balance)} tUSD8, ${fmt(sharesBefore)} pool shares`);
  console.log(`  pool idle cash: ${fmt(idleBefore)} tUSD8`);

  if (amount === 0n) {
    console.log("\nNothing to deposit: the lender holds no tUSD8.");
    return;
  }
  if (amount > balance) throw new UsageError(`the lender holds ${fmt(balance)} tUSD8, less than --amount ${fmt(amount)}`);
  if (paused) throw new UsageError("the pool is paused; deposits are refused until the owner unpauses it");
  console.log(`\nPlan: approve ${fmt(amount)} tUSD8 to the pool, then deposit ${fmt(amount)} tUSD8.`);
  if (network === "aevum" && !values.yes) {
    console.log("Dry run: nothing sent. Re-run with --yes to send exactly the plan above.");
    return;
  }
  assertCanWrite(ctx, "demo:deposit");

  const w = walletFor(ctx, "lender");
  const allowance = await ctx.pub.readContract({ address: ctx.token, abi: erc20Abi, functionName: "allowance", args: [lender, pool] });
  if (allowance < amount) {
    const hash = await w.writeContract({ address: ctx.token, abi: erc20Abi, functionName: "approve", args: [pool, amount], ...(await legacyFees(ctx)) });
    await waitOk(ctx, hash);
    console.log(`  approved   ${hash}`);
  }
  const hash = await w.writeContract({ address: pool, abi: aheadPoolAbi, functionName: "deposit", args: [amount], ...(await legacyFees(ctx)) });
  await waitOk(ctx, hash);
  console.log(`  deposited  ${hash}`);

  const [idleAfter, sharesAfter] = await Promise.all([read<bigint>("idleCash"), read<bigint>("sharesOf", [lender])]);
  console.log(`\nDone: +${fmt(sharesAfter - sharesBefore)} shares (now ${fmt(sharesAfter)}); pool idle cash ${fmt(idleBefore)} -> ${fmt(idleAfter)} tUSD8.`);
});
