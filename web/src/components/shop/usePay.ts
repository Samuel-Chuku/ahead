"use client";

import { aheadCheckoutAbi, aheadPoolAbi, checkoutTypedData, erc20Abi } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { BaseError, decodeEventLog, UserRejectedRequestError, type Address, type Hex } from "viem";
import { useAccount, useReadContract, useSignTypedData, useWaitForTransactionReceipt } from "wagmi";
import { useToken } from "@/components/useToken";
import { useNetwork } from "@/lib/network";
import { authorizationNonce, newOrderId, priceOf } from "@/lib/shop";

/** How long the buyer's signature stays valid. The relayer refuses anything over an hour. */
const WINDOW_S = 30 * 60;

export type PayStage = "idle" | "signing" | "submitting" | "confirming" | "paid" | "failed";

export interface PaidSale {
  orderId: Hex;
  txHash: Hex;
  amount: bigint;
  holdback: bigint;
}

/** Whether the relayer is configured for this network (it says so itself, without the key). */
function useRelay(chainId: number) {
  return useQuery({
    queryKey: ["relay", chainId],
    queryFn: async () => (await (await fetch(`/api/relay?chainId=${chainId}`)).json()) as { enabled: boolean },
    staleTime: 60_000,
  });
}

/**
 * The gasless sale: the buyer signs an EIP-3009 ReceiveWithAuthorization whose nonce binds it to this shop,
 * order and amount; the app's relayer submits payWithAuthorization and pays the gas. The sale is done when
 * the Paid event is in a block; its holdback (if the shop has an advance) is read from that event.
 */
export function usePay(merchant: Address | null, items: string[]) {
  const { net } = useNetwork();
  const { address: buyer, chainId } = useAccount();
  const token = useToken();
  const checkout = net.checkout;
  const amount = priceOf(items) ?? 0n;
  const relay = useRelay(net.chain.id);

  const split = useReadContract({
    address: checkout,
    abi: aheadCheckoutAbi,
    functionName: "splitOf",
    args: merchant ? [merchant, amount] : undefined,
    chainId: net.chain.id,
    query: { enabled: Boolean(checkout && merchant && amount > 0n), refetchInterval: 15_000 },
  });
  const pool = useReadContract({ address: checkout, abi: aheadCheckoutAbi, functionName: "pool", chainId: net.chain.id, query: { enabled: Boolean(checkout) } });
  // The shop's holdback rate while it has an advance open (0 otherwise), for the HOLDBACK chip.
  const holdbackBps = useReadContract({
    address: pool.data as Address | undefined,
    abi: aheadPoolAbi,
    functionName: "holdbackBps",
    args: merchant ? [merchant] : undefined,
    chainId: net.chain.id,
    query: { enabled: Boolean(pool.data && merchant), refetchInterval: 15_000 },
  });
  const balance = useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: buyer ? [buyer] : undefined,
    chainId: net.chain.id,
    query: { enabled: Boolean(buyer && token.address), refetchInterval: 15_000 },
  });

  const [stage, setStage] = useState<PayStage>("idle");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ orderId: Hex; txHash: Hex; amount: bigint } | null>(null);
  const [paid, setPaid] = useState<PaidSale | null>(null);
  const receipt = useWaitForTransactionReceipt({ hash: pending?.txHash, chainId: net.chain.id, query: { enabled: Boolean(pending) } });

  useEffect(() => {
    if (!pending || !receipt.data) return;
    if (receipt.data.status !== "success") {
      setStage("failed");
      setError("The payment reverted on chain. Nothing was charged. Start a new order.");
      return;
    }
    let holdback = 0n;
    for (const log of receipt.data.logs) {
      if (log.address.toLowerCase() !== checkout?.toLowerCase()) continue;
      try {
        const ev = decodeEventLog({ abi: aheadCheckoutAbi, data: log.data, topics: log.topics });
        if (ev.eventName === "Paid") holdback = (ev.args as { holdback: bigint }).holdback;
      } catch {
        // Not a checkout event we decode; skip it.
      }
    }
    setPaid({ ...pending, holdback });
    setStage("paid");
  }, [receipt.data, pending, checkout]);

  async function pay(signTypedDataAsync: ReturnType<typeof useSignTypedData>["signTypedDataAsync"]) {
    if (!merchant || !checkout || !token.address || !buyer || amount === 0n) return;
    setError(null);
    if (balance.data !== undefined && (balance.data as bigint) < amount) {
      setStage("failed");
      setError("Not enough tUSD8 in this wallet for the basket. Nothing was charged.");
      return;
    }
    const orderId = newOrderId();
    const validBefore = BigInt(Math.floor(Date.now() / 1000) + WINDOW_S);
    try {
      setStage("signing");
      const signature = await signTypedDataAsync({
        account: buyer,
        ...checkoutTypedData(net.chain.id, token.address, {
          from: buyer,
          to: checkout,
          value: amount,
          validAfter: 0n,
          validBefore,
          nonce: authorizationNonce(checkout, merchant, orderId, amount),
        }),
      });
      setStage("submitting");
      const res = await fetch("/api/relay", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chainId: net.chain.id,
          merchant,
          items,
          orderId,
          from: buyer,
          amount: amount.toString(),
          validAfter: "0",
          validBefore: validBefore.toString(),
          signature,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { hash?: Hex; error?: string };
      if (!res.ok || !body.hash) throw new Error(body.error ?? "The relayer didn't submit the payment. Nothing was charged.");
      setPending({ orderId, txHash: body.hash, amount });
      setStage("confirming");
    } catch (err) {
      setStage("failed");
      if (err instanceof BaseError && err.walk((e) => e instanceof UserRejectedRequestError)) setError("Your wallet rejected the signature. Nothing was charged.");
      else setError(err instanceof BaseError ? err.shortMessage : err instanceof Error ? err.message : "The payment failed. Nothing was charged.");
    }
  }

  function reset() {
    setStage("idle");
    setError(null);
    setPending(null);
    setPaid(null);
  }

  return {
    amount,
    split: split.data as readonly [bigint, bigint] | undefined,
    holdbackBps: holdbackBps.data === undefined ? undefined : Number(holdbackBps.data),
    relayEnabled: relay.data?.enabled,
    wrongNetwork: Boolean(buyer && chainId !== net.chain.id),
    buyer,
    stage,
    error,
    pending,
    paid,
    pay,
    reset,
  };
}
