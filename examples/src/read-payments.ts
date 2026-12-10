/**
 * Reads every Paid event from AheadCheckout, 1,000 blocks at a time (Aevum's eth_getLogs limit).
 *   FROM_BLOCK=2970000 pnpm example read-payments
 *   ADDRESS=0x… pnpm example read-payments        # only this payer
 *   MERCHANT=0x… pnpm example read-payments       # only this shop
 */
import { formatUnits, getAbiItem, isAddress, type Address } from "viem";
import { aheadCheckoutAbi, erc20Abi, getLogsChunked } from "@aevum-kit/aevum";
import { checkoutAddress, connect } from "./env";

const { client, chain } = await connect();
const checkout = checkoutAddress(chain.id);
const merchant = process.env.MERCHANT && isAddress(process.env.MERCHANT) ? (process.env.MERCHANT as Address) : undefined;
const payer = process.env.ADDRESS && isAddress(process.env.ADDRESS) ? (process.env.ADDRESS as Address) : undefined;

const head = await client.getBlockNumber();
const fromBlock = process.env.FROM_BLOCK ? BigInt(process.env.FROM_BLOCK) : head > 5000n ? head - 5000n : 0n;
const token = await client.readContract({ address: checkout, abi: aheadCheckoutAbi, functionName: "token" });
const decimals = await client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });

const logs = await getLogsChunked(client, {
  address: checkout,
  event: getAbiItem({ abi: aheadCheckoutAbi, name: "Paid" }),
  args: { merchant, payer },
  fromBlock,
  toBlock: head,
  onProgress: (done, total) => process.stderr.write(`\rscanned ${done}/${total} blocks`),
});
process.stderr.write("\n");

for (const log of logs) {
  console.log(`block ${log.blockNumber}  shop ${log.args.merchant}  order ${log.args.orderId}  payer ${log.args.payer}  ${formatUnits(log.args.amount ?? 0n, decimals)}  to the pool ${formatUnits(log.args.holdback ?? 0n, decimals)}`);
}
console.log(`${logs.length} payment(s) between blocks ${fromBlock} and ${head}.`);
