import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["test/*.test.ts"] } },
      // Starts its own anvil (Shanghai) on a free port and deploys with the Phase 1 script.
      { test: { name: "anvil", include: ["test/anvil/**/*.test.ts"], testTimeout: 120_000, hookTimeout: 180_000, fileParallelism: false } },
      // Starts its own fork of Aevum (chain 440050) on a free port. Reads Aevum's public RPC; never sends to it.
      { test: { name: "fork", include: ["test/fork/**/*.test.ts"], testTimeout: 900_000, hookTimeout: 300_000, fileParallelism: false } },
    ],
  },
});
