# Ahead simulator: world model

The simulator at `/simulator` runs Ahead's real rules on a throwaway chain inside the browser. No wallet and no
testnet tokens are needed, and nothing in it touches Aevum.

## What is real and what is simulated

| Part | In the simulator | Same code as production? |
|---|---|---|
| `AheadPool`, `AheadCheckout` | The compiled bytecode from `contracts/out`, deployed on an in-browser EVM (`@ethereumjs/vm`) | **Real**: the same bytecode the Aevum deployment runs |
| Token | `MockUSD8` (6 decimals, anyone can mint) | Simulated: stands in for tUSD8 |
| Underwriting | `agent/src/underwriter/policy.ts` (`decide`), the feature fold from `features.ts`, and `offers.ts` (EIP-712 offer, signing) | **Real**: imported, not copied |
| Rationale text | The agent's template rationale (`rationale.ts`) | Real template; no LLM is called |
| Chain, clock, blocks | One EVM per session; block time is the session clock | Simulated |
| Keys, nonces, sales | Derived from the session seed | Simulated, deterministic |

## Actors

| Actor | Can do | Authority |
|---|---|---|
| Owner | set agent, revoke agent, pause or unpause, set limits, write off | `Ownable2Step` owner of the pool |
| Agent | read features and pool state, sign offers | Pool's `agent`, valid for `agentTtl` (14 days) unless revoked |
| Shop (×3) | register, request an offer, accept, prepay, change payout | Its own address |
| Buyers | pay a shop through the checkout | Their own tUSD8 |
| Lenders | deposit, withdraw | Their pool shares |
| Attacker | forge, tamper with or replay offers; call privileged functions; self-fund buyers (wash) | None |
| Anyone | `markDelinquent` | None needed |

## Invariants (checked after every action)

1. **Conservation:** the sum of every simulated account's tUSD8 equals `totalSupply`.
2. **Pool books:** `totalAssets == idleCash + outstandingPrincipal`, and the pool holds at least `idleCash`.
3. **Outstanding matches the advances:** `outstandingPrincipal` equals the sum of `principal − principalRepaid` over Active and Delinquent advances.
4. **Never over-repaid:** for every advance, `repaid ≤ owed`.
5. **Limits:** `outstandingPrincipal ≤ maxExposure`, each principal is at most `maxPerMerchant`, and each day's originations are at most `dailyCap`.
6. **One use per offer:** no nonce appears in two `OfferAccepted` events.
7. **Authority:** no offer is accepted while the agent is revoked or expired, or while the pool is paused.
8. **Holdback split:** for every sale, holdback equals `min(amount × holdbackBps / 10 000, remaining)`, and the shop gets the rest.
9. **The agent stays inside the limits:** every offer the agent signs is within the pool's on-chain bounds.
10. **Status ladder:** an advance only moves Active → Repaid, Active → Delinquent → (Repaid | WrittenOff), or Active → WrittenOff.

## Scenarios

Each scenario lists its steps, the result code it expects at each step, and the end state it must reach.

- **Happy:**
  - Tier A shop is offered, accepts and repays through sales.
  - Tier C shop prepays to close its advance.
- **Failure:**
  - Too few sales.
  - Offer left to expire.
  - Advance already open.
  - Pool short of cash after lenders withdraw.
  - Pool at its exposure limit.
- **Adversarial:**
  - Wash trading.
  - Forged signer.
  - Tampered principal.
  - Offer used by another shop.
  - Nonce replay.
  - Agent signs over the limits.
  - Agent signs an offer that lives too long.
  - Non-owner calls an owner function.
  - Fake repayment.
  - Order paid twice.
  - Payout changed to dodge the holdback.
- **Authority:**
  - Revoke, after which every later accept fails with `AgentIsRevoked`.
  - Pause, after which accept and deposit stop while repay and withdraw keep working.
  - The agent's 14-day expiry.
- **Time:**
  - A shop falls behind pace: `TooEarly`, then `NotBehindPace`, then `Delinquent`.
  - After the term ends, write-off and recovery.
  - The agent's next decision is `written_off`.
- **Concurrency:** two offers are signed before either is accepted. The second accept fails with `OverDailyCap`.
- **Long horizon:** 60 days with three shops, seeded sales and lenders. The share price rises.
- **Sweep:** random action sequences over many seeds, with every invariant asserted after each step.

## Where it lives

- Engine: `web/src/sim/` (`chain.ts`, `engine.ts`, `world.ts`, `scenarios.ts`), run in a Web Worker (`sim.worker.ts`).
- Page: `web/src/app/simulator`, `web/src/components/sim/`. One button per try (`web/src/sim/tries.ts`), each answer one coloured card (`answer.ts`). Simplified on 9 Dec: the earlier scenario/timeline cockpit was too much to take in.
- Headless suite: `web/src/sim/scenarios.spec.ts`. Run it with `pnpm --filter agent test:sim`.
- Bytecode: `node tools/export-sim-bytecode.mjs` after `forge build`.

## Definition of done (from the simulator-design checklist)

- [x] Production logic runs inside: contract bytecode, `decide()`, `foldFeatures()`, offer signing, signer status, template rationale. The service orchestration (offer reuse, refusals) is mirrored, because it needs a database.
- [x] Every session has an id, seed, scenario, clock, ledger (Transfer postings), authority (on-chain agent and limits) and event log.
- [x] Sessions are isolated: one VM per session, nothing shared at module level.
- [x] The same seed reproduces the same log, and replaying the action list rebuilds the same state. Both are tested.
- [x] The engine never reads the wall clock, global randomness or the network.
- [x] Time is frozen, stepped and advanced. The expiry, behind-pace, write-off and offer-TTL scenarios depend on it.
- [~] Integer units. Postings are derived from every Transfer log and reconciled against `balanceOf` after each step. There are no separate holds: Ahead has no pending-spend state. Idempotency is the contracts' own (offer nonce, order key).
- [x] 10 invariants are asserted after every step. A violation halts the session and is shown.
- [x] The catalogue covers happy, failure, adversarial, time, concurrency (daily-cap race) and long-run scenarios.
- [~] Faults are selectable as actions (attacks, lenders withdrawing, the clock, owner moves). Infrastructure faults (RPC down, stale index) are not simulated: the simulator has no indexer.
- [x] Every action returns a structured result: a code (the contract's custom error or the agent's code), a reason, the rule and the layer that decided it.
- [x] Each attack expects its specific code, with a fresh nonce so it reaches the rule under test.
- [x] Revoke and pause are buttons, and the attempt after them returns the contract's own refusal.
- [~] Each press is a fresh, seeded session, so nothing needs to survive a reload. Answers are not kept after one.
- [x] Each scenario has an expected end state and a pass/fail verdict.
- [n/a] pass^k: the agent here is deterministic code with no LLM in the loop.
- [ ] Dry-run preview before a value-moving action: not built.
- [~] Authority: the owner can narrow the limits (`setLimits`) and revoke with immediate effect. Ahead has no sub-delegation.
- [~] The UI shows each answer (who answered, the verdict, the reason, the code and rule, whether the 10 invariants held) and its steps on request. Live balances and the invariant board were removed for simplicity.
- [~] The engine supports stepping and replay (tested). The page has no fork, export or compare view.
- [~] The suite runs headless (`test:sim`). There is no CI in this repo yet.
- [x] `REAL_VS_SIMULATED.md` exists, and the page shows the legend.
