// pnpm --filter agent demo:fund --network fork|local|aevum [--yes]
// Funds the demo wallets to the design doc Section 18 plan. Tops up only what is missing, so re-running is safe.
//   fork:  mints tUSD8 as tUSD8's master minter and sets gas with anvil cheats (no real funds).
//   local: mints MockUSD8 (open mint) and sets gas with anvil cheats.
//   aevum: prints the exact transfer plan. With --yes it sends the deployer legs with
//          `cast send --account $DEPLOYER_ACCOUNT` (default ahead-deployer; cast asks for the keystore
//          password) and the treasury -> buyer legs with the treasury key.
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { createWalletClient, formatEther, http, parseAbi, parseEther, type Address } from "viem";
import { balanceOf, cli, connect, fmt, legacyFees, parseNetwork, topUp, usd, waitOk, type Ctx } from "./lib/common";
import { BUYER_TUSD8, DEPLOYER_LEGS } from "./lib/plan";
import { GOOD_BUYERS, type WalletName } from "./lib/wallets";


const TUSD8_MASTER_MINTER: Address = "0x4d4b7031D35B74215bebe33F6AF6e682Ea99d0b1";
const ANVIL_0: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const mintAbi = parseAbi([
  "function configureMinter(address minter, uint256 allowance) returns (bool)",
  "function mint(address to, uint256 amount) returns (bool)",
]);

interface Leg {
  to: WalletName;
  address: Address;
  tusd8: bigint;
  gas: bigint;
}

/** What is still missing per deployer leg, given current balances. */
async function missingLegs(ctx: Ctx): Promise<Leg[]> {
  const buyerShort = await Promise.all(
    GOOD_BUYERS.map(async (b) => {
      const have = await balanceOf(ctx, ctx.address(b));
      return have < usd(BUYER_TUSD8) ? usd(BUYER_TUSD8) - have : 0n;
    }),
  );
  const buyersNeed = buyerShort.reduce((a, b) => a + b, 0n);
  return Promise.all(
    DEPLOYER_LEGS.map(async (l) => {
      const address = ctx.address(l.to);
      const [tok, nat] = await Promise.all([balanceOf(ctx, address), ctx.pub.getBalance({ address })]);
      // Treasury only needs what the buyers are still missing; the others are topped up to their target.
      const want = l.to === "treasury" ? buyersNeed : usd(l.tusd8);
      return {
        to: l.to,
        address,
        tusd8: want > tok ? want - tok : 0n,
        gas: parseEther(l.gas) > nat ? parseEther(l.gas) - nat : 0n,
      };
    }),
  );
}

function printPlan(legs: Leg[]): void {
  console.log("Deployer -> wallets (only what is missing):");
  for (const l of legs) {
    console.log(`  ${l.to.padEnd(14)} ${l.address}  ${fmt(l.tusd8).padStart(6)} tUSD8  ${formatEther(l.gas).padStart(6)} tQDAY`);
  }
  const t = legs.reduce((a, l) => a + l.tusd8, 0n);
  const g = legs.reduce((a, l) => a + l.gas, 0n);
  console.log(`  ${"total".padEnd(57)} ${fmt(t).padStart(6)} tUSD8  ${formatEther(g).padStart(6)} tQDAY`);
  console.log(`Then treasury -> ${GOOD_BUYERS.join(", ")}: top each up to ${BUYER_TUSD8} tUSD8.`);
}

async function anvil(ctx: Ctx, method: string, params: unknown[]): Promise<void> {
  await ctx.pub.request({ method, params } as never);
}

/** fork/local: create the tUSD8 and gas out of thin air with anvil cheats. */
async function cheatFund(ctx: Ctx, legs: Leg[]): Promise<void> {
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
    if (l.gas > 0n) {
      const now = await ctx.pub.getBalance({ address: l.address });
      await anvil(ctx, "anvil_setBalance", [l.address, `0x${(now + l.gas).toString(16)}`]);
    }
    if (l.tusd8 > 0n) {
      await waitOk(ctx, await w.writeContract({ address: ctx.token, abi: mintAbi, functionName: "mint", args: [l.address, l.tusd8], ...(await legacyFees(ctx)) }));
    }
  }
  if (ctx.network === "fork") await anvil(ctx, "anvil_stopImpersonatingAccount", [minter]);
}

/** aevum: the deployer legs through cast and the Foundry keystore. The key never passes through this script. */
function castFund(ctx: Ctx, legs: Leg[]): void {
  const account = process.env.DEPLOYER_ACCOUNT?.trim() || "ahead-deployer";
  const base = ["--rpc-url", ctx.rpcUrl, "--legacy", "--account", account];
  for (const l of legs) {
    if (l.tusd8 > 0n) {
      execFileSync("cast", ["send", ctx.token, "transfer(address,uint256)", l.address, l.tusd8.toString(), ...base], { stdio: "inherit" });
    }
    if (l.gas > 0n) execFileSync("cast", ["send", l.address, "--value", l.gas.toString(), ...base], { stdio: "inherit" });
  }
}

cli(async () => {
  const { values } = parseArgs({ options: { network: { type: "string" }, yes: { type: "boolean", default: false } } });
  const network = parseNetwork(values.network);
  const ctx = await connect(network, { yes: values.yes, tokenOnly: true });
  const legs = await missingLegs(ctx);
  console.log(`Network ${network} (chain ${ctx.chainId}), token ${ctx.token}\n`);
  printPlan(legs);
  if (network === "aevum") {
    if (!values.yes) {
      console.log("\nDry run: nothing sent. Re-run with --yes to send exactly the plan above.");
      return;
    }
    castFund(ctx, legs);
  } else {
    await cheatFund(ctx, legs);
  }
  console.log("\nTreasury -> buyers:");
  await topUp(ctx, "treasury", GOOD_BUYERS, usd(BUYER_TUSD8));
  console.log("\nDone.");
});
