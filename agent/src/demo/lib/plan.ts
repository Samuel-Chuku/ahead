import type { WalletName } from "./wallets";

/** Design doc Section 18: what the deployer sends each wallet (tUSD8 and tQDAY). Treasury's tUSD8 goes on to the buyers. */
export const DEPLOYER_LEGS: { to: WalletName; tusd8: string; gas: string }[] = [
  { to: "lender", tusd8: "2.5", gas: "0.02" },
  { to: "treasury", tusd8: "1.8", gas: "0.05" },
  { to: "merchant-good", tusd8: "0", gas: "0.05" },
  { to: "merchant-wash", tusd8: "0.5", gas: "0.05" },
  { to: "relayer", tusd8: "0", gas: "0.5" },
];
/** Each of buyer-1..6, funded by treasury. */
export const BUYER_TUSD8 = "0.3";
/** Each of wash-buyer-1..2, funded by merchant-wash. */
export const WASH_BUYER_TUSD8 = "0.25";
