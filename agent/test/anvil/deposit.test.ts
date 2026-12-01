import { readFileSync } from "node:fs";
import { aheadPoolAbi, erc20Abi } from "@aevum-kit/aevum";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPublicClient, createWalletClient, http, type Address, type PublicClient } from "viem";
import { demo, demoOk, makeDeploy, startAnvil, tmpWalletPath, type Anvil, type DeployOut } from "../helpers/anvil";

let anvil: Anvil;
let dep: DeployOut;
let env: Record<string, string>;
let pub: PublicClient;
let lender: Address;
const OWNER: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"; // deploy-local deploys from anvil 0

beforeAll(async () => {
  anvil = await startAnvil();
  const walletsPath = tmpWalletPath();
  env = { AHEAD_WALLETS: walletsPath, LOCAL_RPC: anvil.url };
  await demoOk("wallets", [], env);
  const w = JSON.parse(readFileSync(walletsPath, "utf8"));
  lender = w.wallets.lender.address;
  dep = await makeDeploy("deploy-local", { LOCAL_RPC: anvil.url, AGENT_ADDRESS: w.wallets.agent.address });
  Object.assign(env, { CHECKOUT_ADDRESS: dep.checkout, POOL_ADDRESS: dep.pool, TOKEN_ADDRESS: dep.token });
  pub = createPublicClient({ transport: http(anvil.url) });
  await demoOk("fund", ["--network", "local"], env); // full plan: lender 2.5 tUSD8
});
afterAll(async () => {
  await anvil?.stop();
});

const pool = <T>(functionName: string, args: unknown[] = []) =>
  pub.readContract({ address: dep.pool, abi: aheadPoolAbi, functionName, args } as never) as Promise<T>;
const lenderBal = () => pub.readContract({ address: dep.token, abi: erc20Abi, functionName: "balanceOf", args: [lender] });

describe("Lender deposit", () => {
  it("deposits --amount, then by default the rest of the lender's balance; a re-run sends nothing", async () => {
    expect(await lenderBal()).toBe(2_500_000n);

    const part = await demoOk("deposit", ["--network", "local", "--amount", "1"], env);
    expect(part.stdout).toContain("deposit 1 tUSD8");
    expect(await pool<bigint>("idleCash")).toBe(1_000_000n);
    expect(await pool<bigint>("sharesOf", [lender])).toBe(1_000_000n); // first deposit is 1:1
    expect(await lenderBal()).toBe(1_500_000n);

    await demoOk("deposit", ["--network", "local"], env);
    expect(await pool<bigint>("idleCash")).toBe(2_500_000n);
    expect(await pool<bigint>("sharesOf", [lender])).toBe(2_500_000n);
    expect(await lenderBal()).toBe(0n);

    const again = await demoOk("deposit", ["--network", "local"], env);
    expect(again.stdout).toContain("Nothing to deposit");
    expect(await pool<bigint>("idleCash")).toBe(2_500_000n);
  });

  it("refuses an amount above the lender's balance, and a paused pool, before sending anything", async () => {
    const over = await demo("deposit", ["--network", "local", "--amount", "5"], env);
    expect(over.status).toBe(2);
    expect(over.stderr).toContain("less than --amount 5");

    await demoOk("fund", ["--network", "local"], env); // lender back to 2.5
    const owner = createWalletClient({ account: OWNER, transport: http(anvil.url), chain: { id: 31337 } as never });
    await pub.waitForTransactionReceipt({ hash: await owner.writeContract({ address: dep.pool, abi: aheadPoolAbi, functionName: "pause", args: [] } as never) });
    const paused = await demo("deposit", ["--network", "local"], env);
    expect(paused.status).toBe(2);
    expect(paused.stderr).toContain("the pool is paused");
    expect(await lenderBal()).toBe(2_500_000n); // nothing moved
  });

  it("rejects a malformed or zero --amount without touching the chain", async () => {
    expect((await demo("deposit", ["--network", "local", "--amount", "abc"], env)).status).toBe(2);
    expect((await demo("deposit", ["--network", "local", "--amount", "0"], env)).status).toBe(2);
  });
});
