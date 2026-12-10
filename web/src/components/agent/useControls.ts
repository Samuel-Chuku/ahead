"use client";

import { aheadDeployment, aheadPoolAbi } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { useReadContracts } from "wagmi";
import { agent } from "@/lib/agent";
import { controlActions, controlEvents, type PoolLimits } from "@/lib/controls";
import { useNetwork } from "@/lib/network";
import { EXPLORER_API, EXPLORER_CHAIN_ID } from "@/lib/tx";

const REFRESH = { refetchInterval: 15_000, refetchIntervalInBackground: false, refetchOnWindowFocus: true } as const;

/**
 * What the pool contract lets the agent do right now, read straight from the chain: the agent's address, its
 * permission's end, whether it is revoked, whether the pool is paused, the hard limits on every offer, and the
 * owner. Plus, on Aevum, the owner's control actions from the explorer.
 */
export function useControls() {
  const { net } = useNetwork();
  const chainId = net.chain.id;
  const pool = aheadDeployment(chainId)?.pool as Address | undefined;
  const p = { address: pool, abi: aheadPoolAbi, chainId } as const;

  const reads = useReadContracts({
    allowFailure: false,
    contracts: [
      { ...p, functionName: "agent" },
      { ...p, functionName: "agentExpiry" },
      { ...p, functionName: "agentRevoked" },
      { ...p, functionName: "paused" },
      { ...p, functionName: "limits" },
      { ...p, functionName: "owner" },
      { ...p, functionName: "MAX_OFFER_TTL" },
    ],
    query: { enabled: Boolean(pool), ...REFRESH },
  });

  // The pool's own events, from the agent's index: they show the action whoever made it, a plain owner key, the
  // owner's smart account (root key or the watchdog's session) or anything else. Explorer fallback for old agents.
  const history = useQuery({
    queryKey: ["agent", "controls", pool],
    enabled: Boolean(pool),
    ...REFRESH,
    queryFn: async () => {
      try {
        return controlEvents((await agent.controls(50)).controls);
      } catch (err) {
        if (chainId !== EXPLORER_CHAIN_ID) throw err;
        const res = await fetch(`${EXPLORER_API}/addresses/${pool}/transactions?filter=to`);
        if (!res.ok) throw new Error(`explorer ${res.status}`);
        return controlActions(((await res.json()) as { items?: unknown }).items);
      }
    },
  });

  const d = reads.data;
  const state = d
    ? {
        agent: d[0] as Address,
        expiry: Number(d[1]),
        revoked: d[2] as boolean,
        paused: d[3] as boolean,
        limits: d[4] as unknown as PoolLimits,
        owner: d[5] as Address,
        maxOfferTtl: Number(d[6]),
      }
    : undefined;

  return { pool, state, reads, history, chainId };
}
