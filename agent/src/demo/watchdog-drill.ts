/**
 * The watchdog drill, for the demo and for checking the session works on the live chain.
 *   --check   (default) prints the owner account, the watchdog's session, and asks the EntryPoint (without
 *             sending) which operations it would accept: revokeAgent and pause yes, unpause no.
 *   --revoke  really revokes the agent through the session (one UserOperation) and records it as a drill. Turn the
 *             agent back on with the root key afterwards (README: Smart accounts).
 * Inside the agent container: docker compose exec agent node --import tsx src/demo/watchdog-drill.ts --check
 */
import { loadConfig } from "../config";
import { SqliteStore } from "../store/sqlite";
import { viemPoolReader } from "../underwriter/chain";
import { viemWatchdogChain } from "../watchdog/chain";
import { Watchdog } from "../watchdog/watchdog";

const config = loadConfig();
if (!config.OWNER_ACCOUNT || !config.WATCHDOG_PRIVATE_KEY) {
  console.error("Set OWNER_ACCOUNT and WATCHDOG_PRIVATE_KEY.");
  process.exit(1);
}
const chain = viemWatchdogChain({
  rpcUrl: config.RPC_URL,
  chainId: config.CHAIN_ID,
  pool: config.deployment.pool,
  account: config.OWNER_ACCOUNT,
  sessionKey: config.WATCHDOG_PRIVATE_KEY as `0x${string}`,
});
const s = await chain.session();
const day = (t: number) => new Date(t * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC";
console.log(`pool owner      ${s.owner}${s.owner.toLowerCase() === s.account.toLowerCase() ? "  (the smart account)" : "  (NOT the smart account)"}`);
console.log(`smart account   ${s.account}  root ${s.root}`);
console.log(`watchdog key    ${s.key}`);
console.log(`session         on ${s.target}, may call ${s.selectors.join(", ")} (revokeAgent, pause)`);
console.log(`                ${day(s.validAfter)} to ${day(s.validUntil)}${s.revoked ? "  REVOKED" : ""}`);
console.log(`gas deposit     ${(Number(s.deposit) / 1e18).toFixed(4)} tQDAY in the EntryPoint`);

if (process.argv.includes("--revoke")) {
  const store = new SqliteStore(config.DB_PATH);
  const reader = viemPoolReader(config.RPC_URL, config.deployment.pool);
  const w = new Watchdog({ store, chain, agentOnChain: () => reader.agentOnChain(), dailyPrincipalLimit: config.WATCHDOG_DAILY_PRINCIPAL });
  const at = Math.floor(Date.now() / 1000);
  console.log("\nrevoking the agent through the watchdog's session…");
  const tx = await w.act(`drill:${at}`, "drill", "drill", "Drill: the watchdog's session key revoked the agent through the owner's smart account.");
  console.log(`done: ${tx}`);
  await store.close();
} else {
  console.log("\nasking the EntryPoint what this session may do (nothing is sent):");
  for (const fn of ["revokeAgent", "pause", "unpause"] as const) {
    const r = await chain.simulate(fn);
    console.log(`  ${fn.padEnd(12)} ${r.accepted ? "accepted" : `refused: ${r.reason}`}`);
  }
}
