import {
  aevumFork,
  aevumTestnet,
  aheadCheckoutAbi,
  aheadDeployments,
  erc20Abi,
  localAnvil,
  TUSD8_ADDRESS,
  TUSD8_DECIMALS,
} from "@aevum-kit/aevum";
import {
  createPublicClient,
  createWalletClient,
  formatGwei,
  formatUnits,
  getAddress,
  http,
  isAddress,
  parseGwei,
  parseUnits,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { loadWallets, type WalletName } from "./wallets";

export type Network = "local" | "fork" | "aevum";

export const NETWORKS: Record<Network, { chain: Chain; chainId: number; rpcEnv: string }> = {
  local: { chain: localAnvil, chainId: 31337, rpcEnv: "LOCAL_RPC" },
  fork: { chain: aevumFork, chainId: 440050, rpcEnv: "FORK_RPC" },
  aevum: { chain: aevumTestnet, chainId: 44005, rpcEnv: "AEVUM_RPC" },
};

export const AEVUM_CHAIN_ID = 44005;

export const fmt = (raw: bigint) => formatUnits(raw, TUSD8_DECIMALS);
export const usd = (s: string) => parseUnits(s, TUSD8_DECIMALS);

export function parseNetwork(v: string | undefined): Network {
  const n = (v ?? "fork") as Network;
  if (!(n in NETWORKS)) throw new UsageError(`--network must be local, fork or aevum (got ${v})`);
  return n;
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export interface Ctx {
  network: Network;
  chain: Chain;
  chainId: number;
  rpcUrl: string;
  pub: PublicClient;
  token: Address;
  checkout: Address;
  pool: Address;
  /** True when writes may be sent. On Aevum (44005) only with --yes. */
  canWrite: boolean;
  account(name: WalletName): PrivateKeyAccount;
  address(name: WalletName): Address;
}

function envAddress(name: string): Address | undefined {
  const v = process.env[name]?.trim();
  if (!v) return undefined;
  if (!isAddress(v)) throw new UsageError(`${name} is not an address`);
  return getAddress(v);
}

/**
 * RPC, chain check, deployment addresses and the wallet file, for one network. Never prints a key.
 * `tokenOnly`: only tUSD8 is needed (demo:fund runs before the Ahead contracts are deployed), so a missing
 * pool or checkout is only an error if something reads it.
 */
export async function connect(network: Network, opts: { yes?: boolean; tokenOnly?: boolean } = {}): Promise<Ctx> {
  const n = NETWORKS[network];
  const rpcUrl = process.env[n.rpcEnv]?.trim() || n.chain.rpcUrls.default.http[0]!;
  const chain: Chain = { ...n.chain, rpcUrls: { default: { http: [rpcUrl] } } };
  // Reads retry 4 times with backoff (1, 2, 4, 8 s): Aevum's public RPC has short outages. Reads are safe to repeat.
  const pub = createPublicClient({ chain, transport: http(rpcUrl, { retryCount: 4, retryDelay: 1_000, timeout: 15_000 }) });
  const actual = await pub.getChainId();
  if (actual !== n.chainId) {
    throw new UsageError(`${rpcUrl} is chain ${actual}, but --network ${network} expects ${n.chainId}`);
  }
  const known = aheadDeployments[network];
  const checkout = envAddress("CHECKOUT_ADDRESS") ?? known?.checkout;
  const pool = envAddress("POOL_ADDRESS") ?? known?.pool;
  // On the fork and Aevum the token is always the real tUSD8; on local anvil it is the deployed MockUSD8.
  const token = envAddress("TOKEN_ADDRESS") ?? known?.token ?? (network === "local" ? undefined : TUSD8_ADDRESS);
  const missing = () =>
    new UsageError(`No Ahead deployment for ${network}. Set CHECKOUT_ADDRESS, POOL_ADDRESS and TOKEN_ADDRESS.`);
  if (!token || (!opts.tokenOnly && (!checkout || !pool))) throw missing();
  const wallets = loadWallets();
  const accounts = new Map<WalletName, PrivateKeyAccount>();
  const account = (name: WalletName) => {
    let a = accounts.get(name);
    if (!a) {
      const w = wallets.wallets[name];
      if (!w) throw new UsageError(`wallet ${name} is missing from the wallet file`);
      a = privateKeyToAccount(w.privateKey as Hex);
      accounts.set(name, a);
    }
    return a;
  };
  return {
    network,
    chain,
    chainId: actual,
    rpcUrl,
    pub: pub as PublicClient,
    token,
    get checkout(): Address {
      if (!checkout) throw missing();
      return checkout;
    },
    get pool(): Address {
      if (!pool) throw missing();
      return pool;
    },
    canWrite: writesAllowed(actual, opts.yes === true),
    account,
    address: (name) => getAddress(wallets.wallets[name]?.address ?? account(name).address),
  };
}

/** Whether a demo script may send transactions: anywhere but Aevum testnet (44005), and there only with --yes. */
export function writesAllowed(chainId: number, yes: boolean): boolean {
  return chainId !== AEVUM_CHAIN_ID || yes;
}

/** Throws unless writes are allowed. On Aevum testnet that needs an explicit --yes. */
export function assertCanWrite(ctx: Ctx, what: string): void {
  if (!ctx.canWrite) {
    throw new UsageError(`${what} would send transactions to Aevum testnet (44005). Re-run with --yes to do that.`);
  }
}

export function balanceOf(ctx: Ctx, who: Address): Promise<bigint> {
  return ctx.pub.readContract({ address: ctx.token, abi: erc20Abi, functionName: "balanceOf", args: [who] });
}

export function orderPaid(ctx: Ctx, merchant: Address, orderId: Hex): Promise<boolean> {
  return ctx.pub.readContract({ address: ctx.checkout, abi: aheadCheckoutAbi, functionName: "orderPaid", args: [merchant, orderId] });
}

/**
 * Gas for one demo transaction: legacy, at exactly the node's eth_gasPrice. Not viem's default, which adds
 * 20%: on a quiet chain the node's price suggestion follows recent transactions, so +20% on every send
 * compounds (1 gwei became 7.4 gwei after 11 sales on the fork, and drained the relayer after 25).
 * Refuses to send above MAX_GAS_PRICE_GWEI (default 5), so a runaway price stops the script instead of the budget.
 */
export async function legacyFees(ctx: Ctx): Promise<{ type: "legacy"; gasPrice: bigint }> {
  const gasPrice = await ctx.pub.getGasPrice();
  const cap = parseGwei(process.env.MAX_GAS_PRICE_GWEI?.trim() || "5");
  if (gasPrice > cap) {
    throw new Error(`gas price ${formatGwei(gasPrice)} gwei is above MAX_GAS_PRICE_GWEI (${formatGwei(cap)} gwei); not sending`);
  }
  return { type: "legacy", gasPrice };
}

/** A wallet client for one demo wallet. Legacy transactions, which Aevum handles best. */
export function walletFor(ctx: Ctx, name: WalletName) {
  return createWalletClient({ account: ctx.account(name), chain: ctx.chain, transport: http(ctx.rpcUrl, { retryCount: 1, timeout: 10_000 }) });
}

/** Sends a tUSD8 transfer from a demo wallet and waits (≤ 30 s) for it to succeed. */
export async function sendToken(ctx: Ctx, from: WalletName, to: Address, amount: bigint): Promise<Hex> {
  assertCanWrite(ctx, "a token transfer");
  const w = walletFor(ctx, from);
  const hash = await w.writeContract({ address: ctx.token, abi: erc20Abi, functionName: "transfer", args: [to, amount], ...(await legacyFees(ctx)) });
  await waitOk(ctx, hash);
  return hash;
}

export async function waitOk(ctx: Ctx, hash: Hex): Promise<void> {
  const r = await ctx.pub.waitForTransactionReceipt({ hash, timeout: 30_000 });
  if (r.status !== "success") throw new Error(`transaction ${hash} reverted`);
}

/** Tops each target up to `target` tUSD8 from `from`, in order, while `from` has funds. Returns what was sent. */
export async function topUp(
  ctx: Ctx,
  from: WalletName,
  targets: WalletName[],
  target: bigint,
  log: (line: string) => void = console.log,
): Promise<{ to: WalletName; amount: bigint; hash: Hex }[]> {
  const sent: { to: WalletName; amount: bigint; hash: Hex }[] = [];
  let available = await balanceOf(ctx, ctx.address(from));
  for (const t of targets) {
    const have = await balanceOf(ctx, ctx.address(t));
    const need = target > have ? target - have : 0n;
    const amount = need < available ? need : available;
    if (amount === 0n) {
      log(`  ${t}: ${fmt(have)} tUSD8${need > 0n ? ` (short ${fmt(need)}, ${from} is empty)` : ", already funded"}`);
      continue;
    }
    const hash = await sendToken(ctx, from, ctx.address(t), amount);
    available -= amount;
    sent.push({ to: t, amount, hash });
    log(`  ${from} -> ${t}: ${fmt(amount)} tUSD8  ${hash}`);
  }
  return sent;
}

/** Runs a CLI main: usage errors print one line and exit 2; other errors exit 1. */
export function cli(main: () => Promise<void>): void {
  main().then(
    () => process.exit(Number(process.exitCode ?? 0)),
    (err: Error) => {
      if (err instanceof UsageError) {
        console.error(`error: ${err.message}`);
      } else {
        // viem errors: the short message plus the RPC's own details (status, reason). Never the request body.
        const e = err as Error & { shortMessage?: string; details?: string };
        console.error(`error: ${e.shortMessage ?? e.message.split("\n")[0]}${e.details ? ` (${e.details})` : ""}`);
      }
      process.exit(err instanceof UsageError ? 2 : 1);
    },
  );
}
