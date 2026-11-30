import type { Address } from "viem";
import { AEVUM_FORK_CHAIN_ID } from "./chain";
import { TUSD8_ADDRESS } from "./contracts";

export interface AheadDeployment {
  token: Address;
  pool: Address;
  checkout: Address;
  /** First block to scan for Ahead events. */
  deployBlock: bigint;
}

/**
 * Ahead contracts per network, keyed by chain ID. Fill a slot from the addresses `make deploy-*` prints.
 *  - aevum (44005): deployed 2026-11-30 by `make deploy-aevum`; source verified on the explorer.
 *  - fork (440050): `make deploy-fork` uses a fresh throwaway deployer each run, so these change on every
 *    deploy and after restarting `make fork`. Update them after each run.
 *  - local (31337): `make deploy-local` on a fresh `make anvil` always gives these addresses.
 */
export const aheadDeployments: Record<"aevum" | "fork" | "local", AheadDeployment | undefined> = {
  aevum: {
    token: TUSD8_ADDRESS,
    pool: "0xb3FadD8979dAa3BbE434cedB8aaCE8A104D668EA",
    checkout: "0x653a93f2018DfcCf6bE8b70d7cA227b27ADE6037",
    deployBlock: 4531473n,
  },
  fork: {
    token: TUSD8_ADDRESS,
    pool: "0xd5fFEA00185845270059abaa77De029eF19fBD89",
    checkout: "0x765f9E15579Dd0f6fa02dBb96Fd1083C3c9F2871",
    deployBlock: 4367510n,
  },
  local: {
    token: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
    pool: "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0",
    checkout: "0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9",
    deployBlock: 0n,
  },
};

const BY_CHAIN: Record<number, keyof typeof aheadDeployments> = {
  44005: "aevum",
  [AEVUM_FORK_CHAIN_ID]: "fork",
  31337: "local",
};

/** The Ahead deployment on `chainId`, or undefined if there is none. */
export function aheadDeployment(chainId: number): AheadDeployment | undefined {
  const key = BY_CHAIN[chainId];
  return key ? aheadDeployments[key] : undefined;
}
