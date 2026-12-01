import { encodeAbiParameters, keccak256, toHex, type Address, type Hex } from "viem";

/**
 * The demo shop: Mama's Provisions, a few fixed items priced 0.02 to 0.08 tUSD8. The app sets every price;
 * the relayer only submits a payment whose amount is exactly what these items cost (priceOf), so nobody can
 * make it pay gas for dust or for another shop.
 */

export interface Item {
  id: string;
  name: string;
  /** Raw tUSD8 units (6 decimals). */
  price: bigint;
}

export const CATALOG: readonly Item[] = [
  { id: "loaf", name: "Sourdough loaf", price: 60_000n },
  { id: "eggs", name: "Half dozen eggs", price: 50_000n },
  { id: "honey", name: "Jar of honey", price: 80_000n },
  { id: "basil", name: "Bunch of basil", price: 20_000n },
];

/** A receipt holds at most 4 lines. */
export const MAX_LINES = 4;

/** The shop sells for the demo merchant only. Null until NEXT_PUBLIC_MERCHANT_GOOD is set. */
export const SHOP_MERCHANT = (process.env.NEXT_PUBLIC_MERCHANT_GOOD?.trim() || null) as Address | null;

const byId = new Map(CATALOG.map((i) => [i.id, i]));

/**
 * What a basket costs, or null if it isn't a basket this shop sells: 1 to 4 known items, each at most once.
 * The server's answer is the only price the relayer accepts.
 */
export function priceOf(itemIds: unknown): bigint | null {
  if (!Array.isArray(itemIds) || itemIds.length < 1 || itemIds.length > MAX_LINES) return null;
  if (new Set(itemIds).size !== itemIds.length) return null;
  let total = 0n;
  for (const id of itemIds) {
    const item = typeof id === "string" ? byId.get(id) : undefined;
    if (!item) return null;
    total += item.price;
  }
  return total;
}

/** A fresh order ID: 32 random bytes, hashed. */
export function newOrderId(): Hex {
  return keccak256(toHex(crypto.getRandomValues(new Uint8Array(32))));
}

/**
 * The EIP-3009 nonce the checkout requires: keccak256(abi.encode(checkout, merchant, orderId, amount)). It binds
 * the buyer's signature to this shop, this order and this amount, so the relayer can't redirect it.
 */
export function authorizationNonce(checkout: Address, merchant: Address, orderId: Hex, amount: bigint): Hex {
  return keccak256(
    encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "bytes32" }, { type: "uint256" }], [checkout, merchant, orderId, amount]),
  );
}
