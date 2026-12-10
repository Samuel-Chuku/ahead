"use client";

import { useQuery } from "@tanstack/react-query";
import { agent } from "./agent";
import { merchantName } from "./merchant";

/**
 * Polling: there is no push, so every read refreshes every 5 seconds. React Query pauses the interval while
 * document.hidden is true (refetchIntervalInBackground: false) and fetches at once when the tab is visible
 * again (refetchOnWindowFocus).
 */
const POLL = { refetchInterval: 5_000, refetchIntervalInBackground: false, refetchOnWindowFocus: true, retry: 1 } as const;

const key = (m: string | null | undefined) => (m ?? "").toLowerCase();

export const useHealth = () => useQuery({ queryKey: ["agent", "health"], queryFn: agent.health, ...POLL });

export const useSales = (m: string | null) =>
  useQuery({ queryKey: ["agent", "sales", key(m)], queryFn: () => agent.sales(m!), enabled: Boolean(m), ...POLL });

export const useAdvance = (m: string | null) =>
  useQuery({ queryKey: ["agent", "advance", key(m)], queryFn: () => agent.advance(m!), enabled: Boolean(m), ...POLL });

export const useDays = (m: string | null) =>
  useQuery({ queryKey: ["agent", "days", key(m)], queryFn: () => agent.days(m!, 35), enabled: Boolean(m), ...POLL });

/** The features endpoint is limited to 30 a minute per IP, so it refreshes every 30 seconds, not 5. */
export const useFeatures = (m: string | null) =>
  useQuery({ queryKey: ["agent", "features", key(m)], queryFn: () => agent.features(m!), enabled: Boolean(m), ...POLL, refetchInterval: 30_000 });

export const useCurrentOffer = (m: string | null) =>
  useQuery({ queryKey: ["agent", "offer", key(m)], queryFn: () => agent.currentOffer(m!), enabled: Boolean(m), ...POLL, refetchInterval: 30_000 });

export const useDecisions = () => useQuery({ queryKey: ["agent", "decisions"], queryFn: () => agent.decisions(100), ...POLL, refetchInterval: 15_000 });

/** What one wallet bought through the checkout, and what each purchase repaid. */
export const usePurchases = (payer: string | null | undefined) =>
  useQuery({ queryKey: ["agent", "purchases", key(payer)], queryFn: () => agent.purchases(payer!, 50), enabled: Boolean(payer), ...POLL });

/** The pool owner's smart account and the watchdog's session (refreshes every 15 seconds). */
export const useWatchdog = () => useQuery({ queryKey: ["agent", "watchdog"], queryFn: agent.watchdog, ...POLL, refetchInterval: 15_000 });

export const usePoolLedger = () => useQuery({ queryKey: ["agent", "pool"], queryFn: () => agent.pool(50), ...POLL });

/** Every shop registered on the checkout, with the names shops gave themselves. */
export const useShops = () => useQuery({ queryKey: ["agent", "shops"], queryFn: agent.shops, ...POLL, refetchInterval: 15_000 });

/**
 * A shop's display name: a demo shop's fixed name first (nobody else may take it), then the name the shop
 * signed for itself, else null (callers show the short address).
 */
export function useShopName(address: string | null | undefined): string | null {
  const shops = useShops();
  if (!address) return null;
  const fixed = merchantName(address);
  if (fixed) return fixed;
  const a = address.toLowerCase();
  return shops.data?.merchants.find((m) => m.address === a)?.name ?? null;
}
