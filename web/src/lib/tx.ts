import { shortHash } from "./format.ts";

/** Aevum testnet: the only chain with an explorer. The fork (440050) and local anvil (31337) have none. */
export const EXPLORER_CHAIN_ID = 44005;
const EXPLORER = "https://explorer-test.qday.info";
/** Blockscout's API on the same host; it allows browser calls from any origin. */
export const EXPLORER_API = `${EXPLORER}/api/v2`;

/** QDay's testnet faucet: free tQDAY for gas and tUSD8 to pay with. */
export const FAUCET_URL = "https://faucet.qday.info/en";

/** A block on the explorer, only on Aevum testnet. */
export const blockUrl = (chainId: number, block: number) => (chainId === EXPLORER_CHAIN_ID ? `${EXPLORER}/block/${block}` : null);

/** An address on the explorer, only on Aevum testnet. */
export const addressUrl = (chainId: number, address: string) => (chainId === EXPLORER_CHAIN_ID ? `${EXPLORER}/address/${address}` : null);

export interface TxRefData {
  /** `0x9f3a…d04e`, lowercase. */
  short: string;
  /** The exact hash, lowercase: the tooltip and what copy puts on the clipboard. */
  full: string;
  /** The explorer link, only on Aevum testnet. */
  url: string | null;
}

/**
 * Everything a page needs to show a transaction. Pages never check the network themselves: on Aevum this
 * gives a link, anywhere else a short hash to copy.
 */
export function txRef(chainId: number, hash: string): TxRefData {
  const full = hash.toLowerCase();
  return { short: shortHash(full), full, url: chainId === EXPLORER_CHAIN_ID ? `${EXPLORER}/tx/${full}` : null };
}
