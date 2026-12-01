import { checkoutTypedData, TUSD8_DECIMALS } from "@aevum-kit/aevum";
import {
  encodeAbiParameters,
  formatUnits,
  hexToBigInt,
  keccak256,
  parseSignature,
  parseUnits,
  type Address,
  type Hex,
  type LocalAccount,
} from "viem";

export const MAX_SALES_PER_RUN = 100;
/** Minimum time between two submitted sales: 1 per second. */
export const MIN_INTERVAL_MS = 1000;
const AUTH_WINDOW_S = 600n;

export interface SalesOptions {
  count: number;
  /** tUSD8, as decimal strings, e.g. "0.02". */
  min: string;
  max: string;
  run: string;
}

export interface PayArgs {
  merchant: Address;
  orderId: Hex;
  from: Address;
  amount: bigint;
  validAfter: bigint;
  validBefore: bigint;
  v: number;
  r: Hex;
  s: Hex;
}

/** What the sales run needs from the chain. The CLI (sales.ts) passes the real one; tests pass fakes. */
export interface SalesChain {
  chainId: number;
  token: Address;
  checkout: Address;
  orderPaid(merchant: Address, orderId: Hex): Promise<boolean>;
  balanceOf(who: Address): Promise<bigint>;
  /** Submits and waits for success. Resolves with the tx hash; throws on failure. */
  submit(args: PayArgs): Promise<Hex>;
  /** Latest block time (seconds). The authorization window starts from chain time, not this machine's clock. */
  chainTime?(): Promise<number>;
}

export interface SalesDeps {
  chain: SalesChain;
  merchant: Address;
  buyers: LocalAccount[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export interface SaleResult {
  index: number;
  orderId: Hex;
  amount: string;
  buyer?: Address;
  txHash?: Hex;
  reason?: string;
}

export interface SalesSummary {
  made: SaleResult[];
  skipped: SaleResult[];
  failed: SaleResult[];
}

export class SalesUsageError extends Error {}

/** Checks the options before anything touches the chain. Returns the bounds in raw units. */
export function validateSalesOptions(o: SalesOptions): { min: bigint; max: bigint } {
  if (!Number.isInteger(o.count) || o.count < 1 || o.count > MAX_SALES_PER_RUN) {
    throw new SalesUsageError(`--count must be a whole number from 1 to ${MAX_SALES_PER_RUN} (got ${o.count})`);
  }
  if (!o.run || o.run.trim() === "") throw new SalesUsageError("--run <label> is required");
  let min: bigint, max: bigint;
  try {
    min = parseUnits(o.min, TUSD8_DECIMALS);
    max = parseUnits(o.max, TUSD8_DECIMALS);
  } catch {
    throw new SalesUsageError(`--min and --max must be tUSD8 amounts (got ${o.min}, ${o.max})`);
  }
  if (min <= 0n || max < min) throw new SalesUsageError(`need 0 < --min <= --max (got ${o.min}, ${o.max})`);
  return { min, max };
}

/** orderId = keccak256(abi.encode(run label, index)). Same label, same orders. */
export function orderIdFor(run: string, index: number): Hex {
  return keccak256(encodeAbiParameters([{ type: "string" }, { type: "uint256" }], [run, BigInt(index)]));
}

/** A fixed amount per order in [min, max], derived from the orderId, so a re-run asks for the same amount. */
export function amountFor(orderId: Hex, min: bigint, max: bigint): bigint {
  return min + (hexToBigInt(orderId) % (max - min + 1n));
}

/** The EIP-3009 nonce the checkout computes: keccak256(abi.encode(checkout, merchant, orderId, amount)). */
export function boundNonce(checkout: Address, merchant: Address, orderId: Hex, amount: bigint): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "bytes32" }, { type: "uint256" }],
      [checkout, merchant, orderId, amount],
    ),
  );
}

const isAlreadyPaid = (e: unknown) => /AlreadyPaid/.test(String((e as Error)?.message ?? e));

/**
 * Makes up to `count` gasless sales. Already-paid orders are skipped (checked first), buyers short of the
 * amount are passed over, and submissions are at least 1 s apart.
 */
export async function runSales(o: SalesOptions, deps: SalesDeps): Promise<SalesSummary> {
  const { min, max } = validateSalesOptions(o);
  if (deps.buyers.length === 0) throw new SalesUsageError("no buyers");
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = deps.log ?? (() => {});
  const { chain, merchant, buyers } = deps;
  const out: SalesSummary = { made: [], skipped: [], failed: [] };
  const balances = new Map<Address, bigint>();
  for (const b of buyers) balances.set(b.address, await chain.balanceOf(b.address));
  let lastSubmit = -Infinity;

  for (let index = 0; index < o.count; index++) {
    const orderId = orderIdFor(o.run, index);
    const amount = amountFor(orderId, min, max);
    const base = { index, orderId, amount: formatUnits(amount, TUSD8_DECIMALS) };
    if (await chain.orderPaid(merchant, orderId)) {
      out.skipped.push({ ...base, reason: "already paid" });
      log(`#${index} skipped: already paid`);
      continue;
    }
    let buyer: LocalAccount | undefined;
    for (let k = 0; k < buyers.length; k++) {
      const b = buyers[(index + k) % buyers.length]!;
      if (balances.get(b.address)! >= amount) {
        buyer = b;
        break;
      }
      log(`#${index} buyer ${b.address} skipped: balance ${formatUnits(balances.get(b.address)!, TUSD8_DECIMALS)} < ${base.amount}`);
    }
    if (!buyer) {
      out.skipped.push({ ...base, reason: "no buyer with enough balance" });
      continue;
    }

    const wait = lastSubmit + MIN_INTERVAL_MS - now();
    if (wait > 0) await sleep(wait);
    lastSubmit = now();

    const nowS = chain.chainTime ? await chain.chainTime() : Math.floor(now() / 1000);
    const validBefore = BigInt(nowS) + AUTH_WINDOW_S;
    const nonce = boundNonce(chain.checkout, merchant, orderId, amount);
    const sig = parseSignature(
      await buyer.signTypedData(
        checkoutTypedData(chain.chainId, chain.token, {
          from: buyer.address,
          to: chain.checkout,
          value: amount,
          validAfter: 0n,
          validBefore,
          nonce,
        }),
      ),
    );
    const v = Number(sig.v ?? 27n + BigInt(sig.yParity));
    try {
      const txHash = await chain.submit({ merchant, orderId, from: buyer.address, amount, validAfter: 0n, validBefore, v, r: sig.r, s: sig.s });
      balances.set(buyer.address, balances.get(buyer.address)! - amount);
      out.made.push({ ...base, buyer: buyer.address, txHash });
      log(`#${index} paid ${base.amount} tUSD8 from ${buyer.address}  ${txHash}`);
    } catch (e) {
      if (isAlreadyPaid(e)) {
        out.skipped.push({ ...base, reason: "already paid" });
        log(`#${index} skipped: already paid`);
      } else {
        const reason = String((e as Error).message ?? e).split("\n")[0]!;
        out.failed.push({ ...base, buyer: buyer.address, reason });
        log(`#${index} failed: ${reason}`);
      }
    }
  }
  return out;
}
