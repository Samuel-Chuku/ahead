// pnpm --filter agent demo:fund --network fork|local|aevum [--plan full|lean] [--yes]
// Funds the demo wallets to a plan. Tops up only what is missing, so re-running is safe.
//   --plan full (default): design doc Section 18 (lender 2.5, treasury 1.8 for buyers at 0.3, merchant-wash 0.5).
//   --plan lean: Phase 3 brief Chunk 0 (buyers 0.15 each via treasury, merchant-wash 0.3, lender later). Funds
//          only what the deployer can cover, in that order, and prints what is still owed. On Aevum it needs
//          DEPLOYER_ADDRESS (fish: set -gx DEPLOYER_ADDRESS (cast wallet address --account ahead-deployer)).
//   fork:  mints tUSD8 as tUSD8's master minter and sets gas with anvil cheats (no real funds).
//   local: mints MockUSD8 (open mint) and sets gas with anvil cheats.
//   aevum: prints the exact transfer plan. With --yes it sends the deployer legs with
//          `cast send --account $DEPLOYER_ACCOUNT` (default ahead-deployer; cast asks for the keystore
//          password) and the treasury -> buyer legs with the treasury key.
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { createWalletClient, formatEther, getAddress, http, isAddress, parseAbi, parseEther, type Address } from "viem";
import { balanceOf, cli, connect, fmt, legacyFees, parseNetwork, topUp, usd, UsageError, waitOk, type Ctx } from "./lib/common";
import { allocate, PLANS, type Need, type PlanName, type PlanSpec } from "./lib/plan";
import { GOOD_BUYERS } from "./lib/wallets";

const TUSD8_MASTER_MINTER: Address = "0x4d4b7031D35B74215bebe33F6AF6e682Ea99d0b1";
const ANVIL_0: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const mintAbi = parseAbi([
  "function configureMinter(address minter, uint256 allowance) returns (bool)",
  "function mint(address to, uint256 amount) returns (bool)",
]);

/** What is still missing per deployer leg of `plan`, given current balances, in the plan's order. */
async function missingLegs(ctx: Ctx, plan: PlanSpec): Promise<Need[]> {
  const buyerTarget = usd(plan.buyerTusd8);
  const buyerShort = await Promise.all(
    GOOD_BUYERS.map(async (b) => {
      const have = await balanceOf(ctx, ctx.address(b));
      return have < buyerTarget ? buyerTarget - have : 0n;
    }),
  );
  const buyersNeed = buyerShort.reduce((a, b) => a + b, 0n);
  return Promise.all(
    plan.legs.map(async (l) => {
      const address = ctx.address(l.to);
      const [tok, nat] = await Promise.all([balanceOf(ctx, address), ctx.pub.getBalance({ address })]);
      // Treasury only needs what the buyers are still missing; the others are topped up to their target.
      const want = l.to === "treasury" ? buyersNeed : usd(l.tusd8);
      return {
        to: l.to,
        tusd8: want > tok ? want - tok : 0n,
        gas: parseEther(l.gas) > nat ? parseEther(l.gas) - nat : 0n,
      };
    }),
  );
}

function printLegs(ctx: Ctx, title: string, legs: Need[]): void {
  console.log(title);
  for (const l of legs) {
    console.log(`  ${l.to.padEnd(14)} ${ctx.address(l.to)}  ${fmt(l.tusd8).padStart(6)} tUSD8  ${formatEther(l.gas).padStart(6)} tQDAY`);
  }
  const t = legs.reduce((a, l) => a + l.tusd8, 0n);
  const g = legs.reduce((a, l) => a + l.gas, 0n);
  console.log(`  ${"total".padEnd(57)} ${fmt(t).padStart(6)} tUSD8  ${formatEther(g).padStart(6)} tQDAY`);
}

/** The deployer's address on Aevum, for the lean plan's budget. Never derived from the keystore here. */
function deployerAddress(): Address {
  const v = process.env.DEPLOYER_ADDRESS?.trim();
  if (!v || !isAddress(v)) {
    throw new UsageError(
      "--plan lean on aevum needs DEPLOYER_ADDRESS. fish: set -gx DEPLOYER_ADDRESS (cast wallet address --account ahead-deployer)",
    );
  }
  return getAddress(v);
}

async function anvil(ctx: Ctx, method: string, params: unknown[]): Promise<void> {
  await ctx.pub.request({ method, params } as never);
}

/** fork/local: create the tUSD8 and gas out of thin air with anvil cheats. */
async function cheatFund(ctx: Ctx, legs: Need[]): Promise<void> {
  const minter = ctx.network === "fork" ? TUSD8_MASTER_MINTER : ANVIL_0;
  const w = createWalletClient({ account: minter, chain: ctx.chain, transport: http(ctx.rpcUrl) });
  if (ctx.network === "fork") {
    await anvil(ctx, "anvil_impersonateAccount", [minter]);
    await anvil(ctx, "anvil_setBalance", [minter, "0x56BC75E2D63100000"]);
    const total = legs.reduce((a, l) => a + l.tusd8, 0n);
    if (total > 0n) {
      await waitOk(ctx, await w.writeContract({ address: ctx.token, abi: mintAbi, functionName: "configureMinter", args: [minter, total], ...(await legacyFees(ctx)) }));
    }
  }
  for (const l of legs) {
    const address = ctx.address(l.to);
    if (l.gas > 0n) {
      const now = await ctx.pub.getBalance({ address });
      await anvil(ctx, "anvil_setBalance", [address, `0x${(now + l.gas).toString(16)}`]);
    }
    if (l.tusd8 > 0n) {
      await waitOk(ctx, await w.writeContract({ address: ctx.token, abi: mintAbi, functionName: "mint", args: [address, l.tusd8], ...(await legacyFees(ctx)) }));
    }
  }
  if (ctx.network === "fork") await anvil(ctx, "anvil_stopImpersonatingAccount", [minter]);
}

/** aevum: the deployer legs through cast and the Foundry keystore. The key never passes through this script. */
function castFund(ctx: Ctx, legs: Need[]): void {
  const account = process.env.DEPLOYER_ACCOUNT?.trim() || "ahead-deployer";
  const base = ["--rpc-url", ctx.rpcUrl, "--legacy", "--account", account];
  for (const l of legs) {
    const address = ctx.address(l.to);
    if (l.tusd8 > 0n) {
      execFileSync("cast", ["send", ctx.token, "transfer(address,uint256)", address, l.tusd8.toString(), ...base], { stdio: "inherit" });
    }
    if (l.gas > 0n) execFileSync("cast", ["send", address, "--value", l.gas.toString(), ...base], { stdio: "inherit" });
  }
}

cli(async () => {
  const { values } = parseArgs({
    options: { network: { type: "string" }, plan: { type: "string", default: "full" }, yes: { type: "boolean", default: false } },
  });
  const network = parseNetwork(values.network);
  if (values.plan !== "full" && values.plan !== "lean") throw new UsageError("--plan must be full or lean");
  const planName = values.plan as PlanName;
  const plan = PLANS[planName];
  if (plan.budgeted && network === "aevum") deployerAddress(); // fail before connecting
  const ctx = await connect(network, { yes: values.yes, tokenOnly: true });
  const missing = await missingLegs(ctx, plan);
  console.log(`Network ${network} (chain ${ctx.chainId}), token ${ctx.token}, plan ${planName}\n`);

  // Budget: what the deployer holds now (Aevum). On fork and local tokens are minted, so there is no limit.
  let budget: { tusd8: bigint; gas: bigint } | undefined;
  if (plan.budgeted && network === "aevum") {
    const d = deployerAddress();
    budget = { tusd8: await balanceOf(ctx, d), gas: await ctx.pub.getBalance({ address: d }) };
    // Keep a little tQDAY on the deployer for its own transactions.
    const keep = parseEther("0.05");
    budget.gas = budget.gas > keep ? budget.gas - keep : 0n;
    console.log(`Deployer ${d} can cover ${fmt(budget.tusd8)} tUSD8 and ${formatEther(budget.gas)} tQDAY now.\n`);
  }
  const { send, owed } = allocate(missing, budget);
  printLegs(ctx, "Deployer -> wallets now (only what is missing):", send);
  if (owed.some((l) => l.tusd8 > 0n || l.gas > 0n)) {
    printLegs(ctx, "\nStill owed after this run (re-run when the deployer has more):", owed.filter((l) => l.tusd8 > 0n || l.gas > 0n));
  }
  console.log(`Then treasury -> ${GOOD_BUYERS.join(", ")}: top each up to ${plan.buyerTusd8} tUSD8.`);

  if (network === "aevum") {
    if (!values.yes) {
      console.log("\nDry run: nothing sent. Re-run with --yes to send exactly the plan above.");
      return;
    }
    castFund(ctx, send);
  } else {
    await cheatFund(ctx, send);
  }
  console.log("\nTreasury -> buyers:");
  await topUp(ctx, "treasury", GOOD_BUYERS, usd(plan.buyerTusd8));
  console.log("\nDone.");
});
