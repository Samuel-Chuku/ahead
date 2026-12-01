import { bytesToBigInt, hashTypedData, type Address, type Hex, type LocalAccount } from "viem";
import type { Offer } from "./chain";

/** Offers expire 1 hour after issue (the pool rejects a longer TTL). */
export const OFFER_TTL_S = 3_600;

/** EIP-712 typed data for an offer: domain "Ahead" v1, bound to the chain and the pool (design doc 2.2). */
export function offerTypedData(chainId: number, pool: Address, offer: Offer) {
  return {
    domain: { name: "Ahead", version: "1", chainId, verifyingContract: pool },
    types: {
      Offer: [
        { name: "merchant", type: "address" },
        { name: "principal", type: "uint256" },
        { name: "feeBps", type: "uint16" },
        { name: "holdbackBps", type: "uint16" },
        { name: "termDays", type: "uint32" },
        { name: "nonce", type: "uint256" },
        { name: "expiresAt", type: "uint64" },
      ],
    } as const,
    primaryType: "Offer" as const,
    message: { ...offer },
  };
}

export function offerHash(chainId: number, pool: Address, offer: Offer): Hex {
  return hashTypedData(offerTypedData(chainId, pool, offer));
}

export function signOffer(account: LocalAccount, chainId: number, pool: Address, offer: Offer): Promise<Hex> {
  return account.signTypedData(offerTypedData(chainId, pool, offer));
}

/** A random 256-bit nonce from the platform CSPRNG. */
export function randomNonce(): bigint {
  return bytesToBigInt(crypto.getRandomValues(new Uint8Array(32)));
}
