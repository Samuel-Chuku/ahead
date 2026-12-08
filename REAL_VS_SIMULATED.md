# What is real in the simulator

The simulator at `/simulator` runs Ahead on a throwaway EVM inside the browser tab. This page says exactly which
parts are production code and which are stand-ins.

| Part | In the simulator | Status |
|---|---|---|
| `AheadPool`, `AheadCheckout` | Creation bytecode from `contracts/out` (exported by `tools/export-sim-bytecode.mjs`), deployed on `@ethereumjs/vm` with Shanghai rules and chain id 44005 | **Real**: the same compiled contracts as the Aevum deployment. Every refusal shown (`NonceUsed`, `AgentIsRevoked`, `OverDailyCap` and so on) is the contract reverting |
| Underwriting decision | `agent/src/underwriter/policy.ts` `decide()` | **Real**: imported, not copied |
| Feature maths | `agent/src/underwriter/featureFold.ts` `foldFeatures()`. The live agent feeds it rows from its SQLite index; the simulator feeds it the session's own sales and transfers | **Real**: imported |
| Offer and signature | `agent/src/underwriter/offers.ts` (EIP-712 typed data, signing). The simulator checks its hash against the pool's `hashOffer` before signing, as the live agent does | **Real**: imported |
| Signer status | `agent/src/underwriter/agentStatus.ts` (`agentStatusOf`, `canSign`) | **Real**: imported |
| Rationale text | `templateRationale()` from `rationale.ts` | **Real** template; no LLM is called |
| Agent service orchestration | Offer reuse and refusals before underwriting | **Mirrored** from `service.ts`, which needs a database and an RPC |
| Token | `MockUSD8` (6 decimals, anyone can mint) | **Simulated**: stands in for tUSD8 |
| Chain, blocks, clock | One VM per session; block time is the session clock and moves only when a step says so | **Simulated** |
| Keys, buyers, nonces, basket sizes | Derived from the session seed | **Simulated**, deterministic |
| Indexer, relayer, RPC | Not used: the simulator reads its own chain directly | **Not simulated** |

A session is a seed, a scenario and a list of actions. Running the same list with the same seed gives the same event
log byte for byte (`pnpm --filter agent test:sim` checks this). After every step the engine checks 10 invariants
(conservation, pool books, outstanding principal, no over-repayment, limits, one use per nonce, authority, holdback
split, the agent staying inside the limits, the status ladder). A broken invariant stops the session and shows the
step where it broke.

Nothing in the simulator is lime, the colour Ahead keeps for money that came back through a real sale on Aevum.
