"use client";

import { aheadCheckoutAbi, aheadPoolAbi, erc20Abi } from "@aevum-kit/aevum";
import type { Address } from "viem";
import { useAccount, useBlockNumber, useReadContract, useReadContracts } from "wagmi";
import { useToken } from "@/components/useToken";
import { useNetwork } from "@/lib/network";
import type { PoolState } from "@/lib/pool";

const REFRESH = { refetchInterval: 15_000, refetchIntervalInBackground: false, refetchOnWindowFocus: true } as const;

/**
 * The pool as the chain has it now: its cash, what's out on advances, its shares, and (with a wallet) the
 * lender's shares, tUSD8 balance and allowance to the pool. The pool address comes from the checkout, so the
 * web app needs no second address setting.
 */
export function usePoolState() {
  const { net } = useNetwork();
  const { address: lender } = useAccount();
  const token = useToken();
  const chainId = net.chain.id;
  const poolQ = useReadContract({ address: net.checkout, abi: aheadCheckoutAbi, functionName: "pool", chainId, query: { enabled: Boolean(net.checkout) } });
  const pool = poolQ.data as Address | undefined;
  const block = useBlockNumber({ chainId, query: { enabled: Boolean(pool), ...REFRESH } });

  const p = { address: pool, abi: aheadPoolAbi, chainId } as const;
  const state = useReadContracts({
    allowFailure: false,
    contracts: [
      { ...p, functionName: "idleCash" },
      { ...p, functionName: "outstandingPrincipal" },
      { ...p, functionName: "totalShares" },
      { ...p, functionName: "paused" },
    ],
    query: { enabled: Boolean(pool), ...REFRESH },
  });

  const t = { address: token.address, abi: erc20Abi, chainId } as const;
  const mine = useReadContracts({
    allowFailure: false,
    contracts: lender
      ? [
          { ...p, functionName: "sharesOf", args: [lender] },
          { ...t, functionName: "balanceOf", args: [lender] },
          { ...t, functionName: "allowance", args: [lender, pool!] },
        ]
      : [],
    query: { enabled: Boolean(pool && lender && token.address), ...REFRESH },
  });

  const s = state.data as readonly [bigint, bigint, bigint, boolean] | undefined;
  const m = mine.data as readonly [bigint, bigint, bigint] | undefined;
  return {
    pool,
    token: token.address,
    lender,
    /** The block the figures were last read at (for the loading line). */
    block: block.data,
    state: s ? ({ idleCash: s[0], outstandingPrincipal: s[1], totalShares: s[2] } satisfies PoolState) : undefined,
    paused: s?.[3],
    mine: m ? { shares: m[0], balance: m[1], allowance: m[2] } : undefined,
    isPending: !net.checkout ? false : poolQ.isPending || state.isPending,
    isError: poolQ.isError || state.isError,
    missing: !net.checkout,
    refetch: () => Promise.all([state.refetch(), mine.refetch()]),
  };
}

export type PoolView = ReturnType<typeof usePoolState>;
