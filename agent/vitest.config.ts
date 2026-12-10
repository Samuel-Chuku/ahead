import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["test/*.test.ts"] } },
      // Starts its own anvil (Shanghai) on a free port and deploys with the Phase 1 script.
      { test: { name: "anvil", include: ["test/anvil/**/*.test.ts"], testTimeout: 120_000, hookTimeout: 180_000, fileParallelism: false } },
      // The web simulator's headless suite: its scenarios, determinism and a random sweep, on the in-page EVM.
      { test: { name: "sim", root: new URL("../web", import.meta.url).pathname, include: ["src/sim/**/*.spec.ts"], testTimeout: 120_000 } },
      // Starts its own fork of Aevum (chain 440050) on a free port. Reads Aevum's public RPC; never sends to it.
      { test: { name: "fork", include: ["test/fork/**/*.test.ts"], testTimeout: 1_200_000, hookTimeout: 1_200_000, fileParallelism: false } },
    ],
  },
});
