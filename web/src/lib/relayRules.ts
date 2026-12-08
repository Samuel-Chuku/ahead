import { isAddressEqual, type Address } from "viem";

/**
 * Which shop the relayer may pay gas for: any shop registered on the
 * checkout, never a shop buying from itself. `registered` is the checkout's isRegistered answer, or null when
 * it couldn't be read, which refuses (no payment is sent on an unknown shop). Returns the error to show, or
 * null when the shop may be paid.
 */
export function shopRefusal(shop: Address, from: Address, registered: boolean | null): { error: string; status: number } | null {
  if (isAddressEqual(shop, from)) return { error: "A shop can't buy from itself. Pay from a different wallet.", status: 400 };
  if (registered === null) return { error: "Couldn't check the shop on the checkout. Nothing was charged; try again.", status: 503 };
  if (!registered) return { error: "That shop isn't registered on the Ahead checkout.", status: 400 };
  return null;
}
