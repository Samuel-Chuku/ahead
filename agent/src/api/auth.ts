import { getAddress, isAddressEqual, recoverTypedDataAddress, type Address, type Hex } from "viem";

/**
 * The merchant's signed offer request (design doc Section 18, item 8). EIP-712 typed data, bound to the chain
 * but to no contract, so wallets show exactly what is being signed.
 */
export const REQUEST_MAX_AGE_S = 5 * 60;
export const REQUEST_MAX_FUTURE_S = 30;
export const REQUEST_ID_MEMORY_S = 10 * 60;

export interface OfferRequest {
  merchant: Address;
  issuedAt: bigint;
  requestId: Hex;
}

export function offerRequestTypedData(chainId: number, request: OfferRequest) {
  return {
    domain: { name: "Ahead Offers", version: "1", chainId },
    types: {
      OfferRequest: [
        { name: "merchant", type: "address" },
        { name: "issuedAt", type: "uint64" },
        { name: "requestId", type: "bytes32" },
      ],
    } as const,
    primaryType: "OfferRequest" as const,
    message: { ...request },
  };
}

export type AuthError =
  | "bad_signature"
  | "wrong_signer"
  | "merchant_mismatch"
  | "request_expired"
  | "request_in_future"
  | "request_replayed";

export class AuthFailure extends Error {
  constructor(readonly code: AuthError) {
    super(code);
    this.name = "AuthFailure";
  }
}

/** Checks requests and remembers used request IDs for 10 minutes (in memory; lost on restart). */
export class RequestVerifier {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly chainId: number,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  /**
   * `merchant` is the merchant the caller wants an offer for; `request` is what the merchant signed. Throws
   * AuthFailure with a distinct code for each way it can fail. Returns the merchant on success.
   */
  async verify(merchant: Address, request: OfferRequest, signature: Hex): Promise<Address> {
    let signer: Address;
    try {
      signer = await recoverTypedDataAddress({ ...offerRequestTypedData(this.chainId, request), signature });
    } catch {
      throw new AuthFailure("bad_signature");
    }
    if (!isAddressEqual(signer, request.merchant)) throw new AuthFailure("wrong_signer");
    if (!isAddressEqual(request.merchant, merchant)) throw new AuthFailure("merchant_mismatch");
    const now = this.now();
    const issued = Number(request.issuedAt);
    if (issued < now - REQUEST_MAX_AGE_S) throw new AuthFailure("request_expired");
    if (issued > now + REQUEST_MAX_FUTURE_S) throw new AuthFailure("request_in_future");
    this.prune(now);
    const id = request.requestId.toLowerCase();
    if (this.seen.has(id)) throw new AuthFailure("request_replayed");
    this.seen.set(id, now + REQUEST_ID_MEMORY_S);
    return getAddress(merchant);
  }

  private prune(now: number): void {
    for (const [id, until] of this.seen) if (until <= now) this.seen.delete(id);
  }
}
