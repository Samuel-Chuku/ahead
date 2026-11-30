// pnpm --filter agent demo:wallets
// Generates the Section 18 demo wallets into AHEAD_WALLETS (default ~/.ahead/demo-wallets.json, mode 600).
// Prints addresses only. Refuses to overwrite an existing file.
import { cli } from "./lib/common";
import { createWallets, walletPath } from "./lib/wallets";

cli(async () => {
  const path = walletPath();
  const addresses = createWallets(path);
  console.log(`Wrote ${path} (mode 600). Keys stay in that file; back it up somewhere safe.\n`);
  for (const [name, address] of Object.entries(addresses)) console.log(`  ${name.padEnd(14)} ${address}`);
  console.log(`\nUse the agent address for the deploy: AGENT_ADDRESS=${addresses.agent}`);
});
