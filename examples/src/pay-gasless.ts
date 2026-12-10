/**
 * Gasless payment, end to end, the way a real app does it:
 *   1. BUYER signs an EIP-3009 ReceiveWithAuthorization (off-chain, free).
 *   2. RELAYER (your backend) submits AheadCheckout.payWithAuthorization and pays the gas.
 * While the shop has an advance open, the checkout sends its holdback to the pool in the same transaction.
 *
 *   pnpm example pay-gasless              # pays MERCHANT 0.02 tUSD8 for a random order id
 *   AMOUNT=0.5 pnpm example pay-gasless
 */
import { createWalletClient, formatUnits, http, keccak256, parseUnits, parseSignature, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevumTestnet, aheadCheckoutAbi, authorizationWindow, checkoutTypedData, erc20Abi, txUrl } from "@aevum-kit/aevum";
import { checkoutAddress, connect, requiredAddress, requiredKey } from "./env";

const { client, chain, rpcUrl } = await connect();
const checkout = checkoutAddress(chain.id);
const merchant = requiredAddress("MERCHANT");
const buyer = privateKeyToAccount(requiredKey("BUYER_KEY"));
const relayer = createWalletClient({ account: privateKeyToAccount(requiredKey("RELAYER_KEY")), chain, transport: http(rpcUrl) });

const token = await client.readContract({ address: checkout, abi: aheadCheckoutAbi, functionName: "token" });
const decimals = await client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });
const amount = parseUnits(process.env.AMOUNT ?? "0.02", decimals);
const orderId = keccak256(toHex(`order-${Date.now()}-${Math.random()}`));

// 1. Buyer signs. The nonce ties the signature to this shop, order and amount.
const nonce = await client.readContract({ address: checkout, abi: aheadCheckoutAbi, functionName: "authorizationNonce", args: [merchant, orderId, amount] });
const { validAfter, validBefore } = authorizationWindow(600);
const signature = await buyer.signTypedData(
  checkoutTypedData(chain.id, token, { from: buyer.address, to: checkout, value: amount, validAfter, validBefore, nonce }),
);
const { v, r, s, yParity } = parseSignature(signature);
console.log(`Buyer ${buyer.address} signed ${formatUnits(amount, decimals)} for order ${orderId}`);

// 2. Relayer submits. Simulate first so a bad signature fails here, not on chain.
const call = {
  account: relayer.account,
  address: checkout,
  abi: aheadCheckoutAbi,
  functionName: "payWithAuthorization",
  args: [merchant, orderId, buyer.address, amount, validAfter, validBefore, v !== undefined ? Number(v) : 27 + (yParity ?? 0), r, s],
} as const;
await client.simulateContract(call);
const hash = await relayer.writeContract({ ...call, type: "legacy" });
const receipt = await client.waitForTransactionReceipt({ hash });

console.log(`Relayer ${relayer.account.address} submitted: ${receipt.status} in block ${receipt.blockNumber}`);
console.log(chain.id === aevumTestnet.id ? txUrl(hash) : `tx ${hash}`);
