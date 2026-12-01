import { aheadPoolAbi } from "@aevum-kit/aevum";
import { createPublicClient, http, type Address, type Hex } from "viem";
import type { PoolState } from "./policy";

/** The offer struct the pool takes in acceptOffer and hashOffer. */
export interface Offer {
  merchant: Address;
  principal: bigint;
  feeBps: number;
  holdbackBps: number;
  termDays: number;
  nonce: bigint;
  expiresAt: bigint;
}

export interface AgentOnChain {
  agent: Address;
  expiry: number;
  revoked: boolean;
}

/** Everything the underwriter reads from the chain at decision time. Fresh reads, never the index. */
export interface PoolReader {
  /** Latest block time (unix seconds): "now" for offer expiry and today's origination bucket. */
  chainTime(): Promise<number>;
  /** Timestamp of a given block (the safe head, where feature windows end). */
  blockTime(block: bigint): Promise<number>;
  poolState(merchant: Address, nowSeconds: number): Promise<PoolState>;
  agentOnChain(): Promise<AgentOnChain>;
  hashOffer(offer: Offer): Promise<Hex>;
  usedNonce(nonce: bigint): Promise<boolean>;
}

/** PoolReader over HTTP JSON-RPC. Each read has a 10 s timeout and 2 retries. */
export function viemPoolReader(rpcUrl: string, pool: Address, timeoutMs = 10_000): PoolReader {
  const client = createPublicClient({ transport: http(rpcUrl, { timeout: timeoutMs, retryCount: 2, retryDelay: 500 }) });
  const read = <T>(functionName: string, args: unknown[] = []) =>
    client.readContract({ address: pool, abi: aheadPoolAbi, functionName, args } as never) as Promise<T>;
  return {
    async chainTime() {
      return Number((await client.getBlock({ blockTag: "latest" })).timestamp);
    },
    async blockTime(block) {
      return Number((await client.getBlock({ blockNumber: block })).timestamp);
    },
    async poolState(merchant, nowSeconds) {
      const [limits, idleCash, outstandingPrincipal, dailyOriginatedToday, advance] = await Promise.all([
        read<PoolState["limits"]>("limits"),
        read<bigint>("idleCash"),
        read<bigint>("outstandingPrincipal"),
        read<bigint>("dailyOriginated", [BigInt(Math.floor(nowSeconds / 86_400))]),
        read<{ status: number }>("activeAdvance", [merchant]),
      ]);
      return {
        limits: {
          maxPerMerchant: limits.maxPerMerchant,
          maxExposure: limits.maxExposure,
          dailyCap: limits.dailyCap,
          minFeeBps: Number(limits.minFeeBps),
          maxFeeBps: Number(limits.maxFeeBps),
          minHoldbackBps: Number(limits.minHoldbackBps),
          maxHoldbackBps: Number(limits.maxHoldbackBps),
          minTermDays: Number(limits.minTermDays),
          maxTermDays: Number(limits.maxTermDays),
        },
        idleCash,
        outstandingPrincipal,
        dailyOriginatedToday,
        advanceStatus: Number(advance.status),
      };
    },
    async agentOnChain() {
      const [agent, expiry, revoked] = await Promise.all([read<Address>("agent"), read<bigint>("agentExpiry"), read<boolean>("agentRevoked")]);
      return { agent, expiry: Number(expiry), revoked };
    },
    hashOffer: (offer) => read<Hex>("hashOffer", [offer]),
    usedNonce: (nonce) => read<boolean>("usedNonce", [nonce]),
  };
}
