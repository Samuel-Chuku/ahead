# Ahead

**Working-capital advances for merchants who sell in tUSD8 on QDay Aevum, repaid automatically from their future sales.**

| | |
|---|---|
| Live app | **[ahead.samu3l.online](https://ahead.samu3l.online)** (mirror: [ahead-sandy.vercel.app](https://ahead-sandy.vercel.app)) |
| Simulator | [ahead.samu3l.online/simulator](https://ahead.samu3l.online/simulator): every rule on a chain in your tab, no wallet needed |
| Agent API | [api.ahead.samu3l.online/health](https://api.ahead.samu3l.online/health) |
| Demo video | **[youtu.be/T4AyLHwKre0](https://youtu.be/T4AyLHwKre0)** (3:59) |
| Contracts | [AheadPool](https://explorer-test.qday.info/address/0xb3FadD8979dAa3BbE434cedB8aaCE8A104D668EA) · [AheadCheckout](https://explorer-test.qday.info/address/0x653a93f2018DfcCf6bE8b70d7cA227b27ADE6037), source verified on Aevum testnet |

## The problem

Small shops run out of stock money before they run out of customers. A shop that could sell twice as much this
month cannot buy twice the stock, because the bank says no or prices the loan out of reach.

- The finance gap for small businesses in emerging markets is **$4.0 trillion**, and 38% of their demand for credit
  goes unmet ([IFC, 2026](https://www.ifc.org/en/insights-reports/2026/msme-finance-gap-in-emerging-markets-and-developing-economies)).
- In Nigeria, small businesses start mostly on **personal savings (68.3%)**; only 21.6% used bank credit
  ([NBS and SMEDAN, 2017](https://nigerianstat.gov.ng/download/966)).
- Where a bank does lend, the average maximum lending rate was **32.62%** in September 2026
  ([ThisDay, from CBN data](https://www.thisdaylive.com/2026/10/26/despite-cut-in-mpr-average-maximum-lending-rate-rises-to-32-62/)).

A fixed monthly repayment is the other trap: it is due in a slow month just the same as in a busy one.

## How Ahead solves it

A merchant who takes payments through Ahead's checkout builds an on-chain sales history. An underwriting agent
reads that history, decides whether to offer an advance and on what terms, and signs the offer. The merchant
accepts it in one transaction and the principal lands in their wallet. From then on, a fixed share of every sale
(the holdback) goes back to the lending pool, until the advance plus a flat fee is repaid. There are no
collections and no monthly payments: the merchant repays as they sell, or early from their own wallet if they choose.

It is Stripe Capital and Shopify Capital rebuilt on stablecoin rails. The financing sits inside the checkout, so
repayment happens at the moment of sale. Lenders fund the pool and earn the fee.

The agent can never move money. It can only sign offers, and the pool contract enforces hard limits on what a
signed offer may contain. A stolen agent key does bounded damage, and the owner shuts it off with one transaction.

## Where each judging criterion shows

| Criterion | Where to see it |
|---|---|
| **User experience** | One-click gasless checkout (`/shop`): the buyer signs once, pays no gas, and sees the split before paying. A wallet strip on every page says which wallet the site acts for, its balance and its shop. Every error is in plain words, inside the panel that failed (`This offer expired before it reached a block. Request a new one.`). Works from 360px, light and dark |
| **Narrative and demo** | The problem with sourced figures (above), the [demo video](https://youtu.be/T4AyLHwKre0), and [How to test](#how-to-test): a 3-minute browser walkthrough and a terminal one |
| **Verifiable on chain** | Every sale, advance and repayment in the app links to its transaction on the explorer. Open any repayment (Lend page, a shop's ledger, or your purchases on `/shop`) to trace it to the sale that paid it, split into principal and fee. The agent's decision log names the block it read |
| **Documentation** | [Architecture](#how-it-works), [environment variables](#environment-variables), [testnet addresses](#live-on-aevum-testnet), [reproduction](#run-it-locally), [platform integration](#platform-integration), [API with examples](#agent-api), [known limits](#known-limits), [roadmap](#business-model-and-roadmap) |
| **Innovation** | Revenue-based financing inside the checkout: repayment happens in the same transaction as the sale, so there is no schedule to miss. An agent underwrites from public sales history, traces who funded the buyers to catch wash trading, and can only sign offers a contract checks against hard limits |
| **Platform integration** | tUSD8's EIP-3009 `receiveWithAuthorization` for gasless one-signature payments, EIP-712 offers bound to chain and pool, a scoped and expiring agent key with spend caps enforced on chain, the pool owner as an **ERC-4337 smart account** on Aevum's EntryPoint v0.7 with a **scoped session key** for the watchdog agent, the `@aevum-kit/aevum` package, the Blockscout API. See [Platform integration](#platform-integration) |
| **Code quality** | 132 contract tests (fuzzed conservation, invariants, reentrancy, replay), agent tests for retries, reorgs, circuit breaker and idempotent offers, a simulator that runs the real contracts and agent code with 10 invariants, and Slither. See [Tests](#tests) |
| **Real-world utility** | Small shops that already take stablecoins, with no credit history a bank reads. Lenders earn the fee. See [Business model and roadmap](#business-model-and-roadmap) |
| **Safety and controls** | Least privilege (the agent only signs), a 14-day agent permission, per-shop, per-day and total spend caps, instant `revokeAgent`, a watchdog agent whose session key can only switch the underwriter off (never back on), a pause that keeps repayments and withdrawals open, and an LLM that only writes explanations and can't change a number. See [What the agent can and cannot do](#what-the-agent-can-and-cannot-do) and [Smart account and watchdog](#smart-account-and-watchdog) |

---

## How to test

Everything below runs against the live app, [ahead-sandy.vercel.app](https://ahead-sandy.vercel.app), and the live contracts on Aevum testnet. The demo shop is **Mama's Provisions**
(`0x93abb2B23159f3180257BEa2e35a46BAE18574d7`), an honest shop with real sales and an open advance. **Bright Star
Gadgets** (`0x7edDd5C0e261c134E10A900C383d6F6B283F2B7D`) buys from itself through wallets it funded, and the agent
declines it.

### In the browser, no wallet needed (about 3 minutes)

1. **Home** (`/`): the loop replayed from the demo shop's real sales, the research with its sources, and how one
   sale splits between the shop and the pool.
2. **Shops** (`/merchants`): Mama's Provisions at tier B; Bright Star Gadgets **Declined · wash trading**.
3. **Mama's Provisions** (click it): the Advance Ticket filling from real repayments, the tier ladder, active days,
   and the sales ledger grouped by day. Filter to **Paid back** to see only the sales that repaid the advance.
   Every row links to its transaction on the explorer.
4. **Agent** (`/agent`): every decision the underwriter made, with its features, terms or decline reasons, and a
   plain-language rationale.
5. **Lend** (`/lend`): the pool's cash, money out on advances, fee income, and the share price above 1.00.
6. **Simulator** (`/simulator`): "Try to break Ahead". Buttons for asking for an advance, the owner's controls and
   time, plus five families of cheats that each open into sub-options (fake its sales: wash trading, buying from
   itself, a few friends, one big buyer, tiny sales; misuse an offer; steal the agent's key; cheat on payments;
   pretend to be the owner), every one hitting a different rule. Under each answer, **Now try** buttons carry on
   with the same practice chain to test what the answer claims: while paused, a lender withdraws (works), deposits
   (blocked) and sales still repay; after a write-off, the shop's sales still repay the pool and the agent never
   lends to it again. A *Who's who* box explains the shops, lenders, agent, pool owner and contract. Each press runs the attempt on a practice chain in your tab and shows the answer as one
   coloured card: an offer or acceptance, the agent declining and why, or the contract blocking it and why. It runs
   the real contract bytecode and the agent's real underwriting code; see [`REAL_VS_SIMULATED.md`](REAL_VS_SIMULATED.md).

### In the browser, with a wallet

You need a browser wallet on Aevum testnet (chain `44005`, RPC `https://rpc-test.qday.info`) holding a little
tUSD8 and tQDAY from the [QDay testnet faucet](https://faucet.qday.info/en) (also linked from the app's side rail).

1. **Buy** (`/shop`): pick an item and pay. You sign once and pay no gas; the app's relayer submits the payment.
   Open Mama's Provisions: while it has an advance open, 15% of your payment shows up as a repayment on its ticket.
2. **Sell** (`/sell`): connect, then **Request offer**. A new wallet has no sales history, so the agent declines
   and tells you why. That refusal is the agent working as designed.
3. **Lend** (`/lend`): deposit a small amount and watch your shares; withdraw it again.

### In a terminal, against the live deployment

Needs `curl` and `jq`; the `cast` lines need [Foundry](https://book.getfoundry.sh/getting-started/installation).

```bash
AGENT=https://api.ahead.samu3l.online
RPC=https://rpc-test.qday.info
POOL=0xb3FadD8979dAa3BbE434cedB8aaCE8A104D668EA
GOOD=0x93abb2B23159f3180257BEa2e35a46BAE18574d7
WASH=0x7edDd5C0e261c134E10A900C383d6F6B283F2B7D

curl -s $AGENT/health | jq                             # indexer caught up, agent ok
curl -s $AGENT/merchants/$GOOD/features | jq           # what the underwriter sees: sales, active days, tier
curl -s $AGENT/merchants/$WASH/features | jq           # the wash-trading share that gets it declined
curl -s $AGENT/merchants/$GOOD/advance | jq '.advance | {status, owed, repaid, remaining}'
curl -s $AGENT/decisions | jq '.decisions[0]'          # the latest underwriting decision and its rationale
curl -s $AGENT/pool | jq .totals                       # money advanced, repaid, fee income

cast call $POOL "totalAssets()(uint256)" --rpc-url $RPC   # pool value in raw tUSD8 (6 decimals)
cast call $POOL "paused()(bool)" --rpc-url $RPC
cast call $POOL "agentRevoked()(bool)" --rpc-url $RPC
```

### In a terminal, from source

```bash
git clone https://github.com/Samuel-Chuku/ahead && cd ahead
make install    # Solidity libraries and JS packages (Node 24, pnpm, Foundry)
make check      # build, all contract, agent and web tests, fork tests against real tUSD8, typecheck (about 2 minutes)
make test-sim   # the simulator's suite (about 3 minutes)
```

The full local run (a fork of Aevum, demo wallets, sales, the agent and the web app) is in
[Run it locally](#run-it-locally).

---

## Contents

- [Where each judging criterion shows](#where-each-judging-criterion-shows)
- [How to test](#how-to-test)
- [Live on Aevum testnet](#live-on-aevum-testnet)
- [How it works](#how-it-works)
- [Web app](#web-app)
- [Smart account and watchdog](#smart-account-and-watchdog)
- [What the agent can and cannot do](#what-the-agent-can-and-cannot-do)
- [How the underwriter decides](#how-the-underwriter-decides)
- [Agent API](#agent-api)
- [Platform integration](#platform-integration)
- [Environment variables](#environment-variables)
- [Business model and roadmap](#business-model-and-roadmap)
- [Project layout](#project-layout)
- [Run it locally](#run-it-locally)
- [Tests](#tests)
- [Static analysis (Slither)](#static-analysis-slither)
- [Known limits](#known-limits)
- [Provenance](#provenance)
- [Credits and license](#credits-and-license)

---

## Live on Aevum testnet

| | |
|---|---|
| Network | QDay Aevum testnet, chain ID `44005`, RPC `https://rpc-test.qday.info` |
| Explorer | [explorer-test.qday.info](https://explorer-test.qday.info) (Blockscout) |
| Token | tUSD8 [`0x4565…3483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483), 6 decimals, EIP-3009 |
| **AheadPool** | [`0xb3FadD8979dAa3BbE434cedB8aaCE8A104D668EA`](https://explorer-test.qday.info/address/0xb3FadD8979dAa3BbE434cedB8aaCE8A104D668EA) (source verified) |
| **AheadCheckout** | [`0x653a93f2018DfcCf6bE8b70d7cA227b27ADE6037`](https://explorer-test.qday.info/address/0x653a93f2018DfcCf6bE8b70d7cA227b27ADE6037) (source verified) |
| **AheadAccount** (the pool's owner) | [`0xa7730E36D2b2faCDf8a3400F1e7912Ed616d02fa`](https://explorer-test.qday.info/address/0xa7730E36D2b2faCDf8a3400F1e7912Ed616d02fa) |
| Offer-signing agent | [`0xd3C0e8FC0f70531890Beb2E95A9Ef34fea85dd5E`](https://explorer-test.qday.info/address/0xd3C0e8FC0f70531890Beb2E95A9Ef34fea85dd5E) |
| Deploy block | `4531473` (30 Nov 2026) |
| Agent permission | Expires 24 Dec 2026 13:05 UTC (renewed by `setAgent` on 10 Dec); after that the owner calls `setAgent` again |

The addresses also live in [`packages/aevum/src/addresses.ts`](packages/aevum/src/addresses.ts), which the agent
and the demo scripts read. The step-by-step deploy is in [`docs/deploy-aevum.md`](docs/deploy-aevum.md).

---

## How it works

![Ahead architecture: the buyer, shop, lender and owner on the left; the web app and the agent service off chain; AheadCheckout and AheadPool on Aevum testnet; and the four flows: pay, ask, accept, repay](docs/architecture.svg)

Four flows, numbered in the diagram:

1. **Pay.** A buyer signs a tUSD8 payment; the web app's relayer submits it to AheadCheckout, so the buyer pays no gas.
2. **Ask.** The shop signs an offer request; the agent scores its sales from the indexer and signs an offer, or declines.
3. **Accept.** The shop sends the signed offer to AheadPool in one transaction; the pool checks it against its limits and pays the principal to the shop.
4. **Repay.** While an advance is open, the checkout splits every sale: the shop's share goes to the shop, the holdback goes back to the pool (the lime arrow, the only lime in the diagram).

<details>
<summary>The same, as text</summary>

```
 Buyer ──signs EIP-3009──▶ Relayer ──payWithAuthorization──▶ AheadCheckout
                                                              │
                                    no active advance ────────┼──▶ 100% to merchant
                                    active advance   ─────────┼──▶ (100 - h)% to merchant
                                                              └──▶ h% to AheadPool.recordRepayment()

 Merchant ──signed request──▶ Underwriter agent ──reads──▶ Indexer (SQLite cache of Aevum logs)
                                   │ deterministic policy → terms
                                   │ LLM → plain-language rationale only
                                   └──EIP-712 signed Offer──▶ Merchant
 Merchant ──acceptOffer(offer, sig)──▶ AheadPool ──checks agent limits──▶ principal to merchant

 Lender ──deposit / withdraw──▶ AheadPool (shares)
 Owner  ──setAgent / revokeAgent / setLimits / pause / writeOff──▶ AheadPool
```

</details>

**AheadCheckout** ([`contracts/src/AheadCheckout.sol`](contracts/src/AheadCheckout.sol)) is a multi-merchant
checkout. Buyers pay gasless: they sign an EIP-3009 authorization and a relayer submits it. The authorization's
nonce must equal `keccak256(checkout, merchant, orderId, amount)`, so a relayer cannot redirect a signature to a
different merchant or order. Each `(merchant, orderId)` can be paid once. If the merchant has an open advance, the
checkout splits the payment in the same transaction: the holdback to the pool, the rest to the merchant's payout
address. Changing the payout address does not dodge the holdback, because the split happens in the checkout.
The checkout has no owner.

**AheadPool** ([`contracts/src/AheadPool.sol`](contracts/src/AheadPool.sol)) holds lenders' tUSD8 as a simple share
vault and the advances made from it.

- `totalAssets = idleCash + outstandingPrincipal`. Fee income counts only once it is received, so the share price
  rises on realised income only. `idleCash` is an internal counter, never `balanceOf`, so tokens sent straight to
  the pool cannot inflate the share price.
- Every repayment is split pro rata into principal and fee. The repayment that closes an advance clears the exact
  principal left, so no rounding dust stays outstanding.
- Anyone can flag an advance `Delinquent` after 7 days if it is repaying at under half the expected pace. After
  the term ends, the owner can write off the unpaid principal; the holdback keeps running as recovery.
- `pause()` stops new advances and deposits. Repayments, prepayment and withdrawals keep working, so a pause never
  traps funds or breaks a merchant's checkout.
- No upgradeability. The owner cannot move lenders' or merchants' funds.

```
None ──acceptOffer──▶ Active ──repaid == owed──▶ Repaid ──acceptOffer──▶ Active (new advance)
                        │
                        ├──markDelinquent──▶ Delinquent ──repaid == owed──▶ Repaid
                        │                        │
                        └────────────────────────┴──writeOff (after termEnd)──▶ WrittenOff
```

**The agent service** ([`agent/`](agent)) is one Node process with three parts:

- **Indexer:** syncs the Ahead contracts' events and every tUSD8 `Transfer` into SQLite, 1,000 blocks per call,
  2 confirmations behind the head, resuming 20 blocks back after a restart. The chain is the source of truth; the
  index is a cache that can be deleted and rebuilt.
- **Underwriter:** scores a merchant from the index, applies a fixed policy, signs an EIP-712 offer and logs the
  decision. An LLM writes the explanation and nothing else.
- **HTTP API:** health, offer requests, the public decision log, and a merchant's scored features.

---

## Web app

A Next.js app in [`web/`](web) with a landing page and seven app pages, all reading live from the chain and the agent:

| Page | Who it is for | What it shows |
|---|---|---|
| `/shop` | Buyer | Any shop on the checkout (Mama's Provisions by default). The buyer signs one EIP-3009 authorization and the app's relayer (`/api/relay`) submits it, so the buyer pays no gas. **Your purchases** lists what the connected wallet bought, a page at a time, filtered by shop or by whether it repaid an advance, with the same sale tree as the Lend page |
| `/sell` | Merchant | The connected wallet's own merchant page, with **Request offer**, **Accept** and **Repay early** (some or all of the advance, from the shop's wallet, with a preview of what it changes) |
| `/merchants` | Anyone | Every shop on the checkout: its tier or why it would be declined, and its open advance |
| `/merchants/<address>` | Anyone | Any shop's merchant page: the Advance Ticket (offer terms, or the open advance filling from real sales until Repaid), tier ladder, active days and the sales ledger, where each sale's **+ back** chip opens its repayment tree (pool share as principal and fee, the rest to the shop). Read-only unless the connected wallet is that shop |
| `/lend` | Lender | Pool cash, outstanding principal and share price; deposit and withdraw; the pool's ledger with every repayment split into principal and fee |
| `/agent` | Anyone | The underwriter's public decision log: features, terms or decline reasons, the rationale, and the acceptance transaction |
| `/simulator` | Anyone | "Try to break Ahead": 30 tries, with the cheats grouped into five families of sub-options, each running one attempt (ask, cheat, revoke, pause, wait) on an in-tab EVM with the real `AheadPool`/`AheadCheckout` bytecode and the agent's own `decide()`, feature maths and offer signing. Each answer is a card: offer, declined (with the reason) or blocked by the contract (with the rule). 10 safety invariants checked after every step. Nothing touches Aevum |

Every page opens with a thin wallet strip: the connected wallet's address (copy, explorer link), the network, its
tUSD8 balance, its shop if it is one, and a link to its purchases. Disconnected, it says everything reads without a
wallet and offers Connect.

The home page (`/`) is the landing: it replays the Ahead loop on the Advance Ticket from the demo merchant's real
sales on Aevum, sets out the research behind the product with every figure linked to its source, works through how
a real sale splits, and shows the agent scoring an honest shop and a wash-trading one. Every transaction links to
the explorer on Aevum.

The relayer pays gas from a dedicated test wallet (`RELAYER_PRIVATE_KEY`, server-side only). It only calls
`payWithAuthorization` on Ahead's checkout for the shop's merchant at the basket's price, skips orders already
paid, simulates before sending, and is rate-limited per IP, per payer and per day.

---

## Smart account and watchdog

The pool's owner is an ERC-4337 smart account, [`AheadAccount`](contracts/src/AheadAccount.sol), on Aevum's
canonical EntryPoint v0.7 (`0x0000000071727De22E5E9d8BAf0edAc6f37da032`). Power over the pool is split:

| Key | What it may do | Ends |
|---|---|---|
| **Root key** (the deployer) | Everything the owner can: set or renew the agent, change limits, pause and unpause, write off, add or end sessions, hand ownership back | Only by handing the root over |
| **Watchdog session key** (held by the agent service) | Call `revokeAgent()` or `pause()` on the pool. Nothing else: not on another contract, not with value, not in a batch, never on the account itself, so it can't grant itself more | Its expiry (30 days), or the root's `revokeSession` at once |

The watchdog is a second agent with one power: switching the underwriter off. Every 30 seconds it checks the
index, and it revokes the agent if:

- an advance was accepted on an offer this service never signed (someone else holds the agent key), or
- more than 1.5 tUSD8 of principal was accepted in 24 hours (below the pool's own 2 tUSD8 daily cap).

It signs a UserOperation with its session key and, since Aevum has no public bundler, submits it to the EntryPoint
itself; the gas comes from the account's EntryPoint deposit. The EntryPoint enforces the session's time window, and
`validateUserOp` refuses anything outside its scope (`AA24 signature error`). Each finding is acted on once, never
while the agent is already off, and only the root key turns things back on. The Agent page shows the account, the
session's scope and expiry, the watchdog's rules and everything it did, each with its transaction.

```bash
# What the session may do, asked of the EntryPoint without sending anything
docker compose exec agent node --import tsx src/demo/watchdog-drill.ts --check
#   revokeAgent  accepted
#   pause        accepted
#   unpause      refused: AA24 signature error

# Turn the agent back on after a revoke: only the root key can
cast send <AheadAccount> "execute(address,uint256,bytes)" <AheadPool> 0 \
  $(cast calldata "setAgent(address)" <agent>) --account ahead-deployer --rpc-url https://rpc-test.qday.info --legacy
```

The migration is one script, `make deploy-account ACCOUNT=<owner keystore> WATCHDOG=<session key address>`: deploy
the account, fund its gas deposit, `transferOwnership` to it, accept through the root key, add the watchdog session.
It was rehearsed on a fork of Aevum against the live pool and the real EntryPoint
([`AheadAccountFork.t.sol`](contracts/test/fork/AheadAccountFork.t.sol)), including handing ownership back.

## What the agent can and cannot do

The agent key can only sign offers. It holds no tUSD8 and is not the owner. `acceptOffer` rejects any offer that
breaks one of these checks, whatever the agent signed:

| Check | Current limit |
|---|---|
| The signer is the current agent, not revoked | `revokeAgent()` stops it in one transaction |
| The agent's permission has not expired | 14 days after `setAgent` |
| The offer has not expired and lives at most 1 hour | |
| The nonce has not been used | |
| The caller is the merchant named in the offer, registered in the checkout, with no open advance | |
| Principal per merchant | at most 1.5 tUSD8 |
| Total outstanding principal | at most 2.5 tUSD8 |
| New principal per UTC day | at most 2 tUSD8 |
| Fee | 3% to 12% |
| Holdback | 5% to 25% of each sale |
| Term | 7 to 90 days |
| The pool has the idle cash | |

The owner can change the limits with `setLimits`. They are sized for the testnet budget.

**If the agent key leaks**, an attacker can approve at most the daily cap per day, only to registered merchants,
only within the fee, holdback and term bounds, until the owner revokes the agent. Offers are bound to chain ID and
pool address (EIP-712 domain `"Ahead"`, version `1`), so a signature cannot be replayed on a fork or another chain.

---

## How the underwriter decides

The decision is deterministic code ([`agent/src/underwriter/policy.ts`](agent/src/underwriter/policy.ts)). The
same history always gives the same answer.

**Features** ([`features.ts`](agent/src/underwriter/features.ts)), over the 30 and 7 days ending at the indexer's
safe head: sales volume and count, distinct payers, the top payer's share of volume, active UTC selling days, and
the **wash share**: the share of volume paid by buyers the merchant funded (they received tUSD8 from the
merchant or any payout address it has used) or by those addresses themselves. Sales under 0.01 tUSD8 count
toward volume but not toward sales, payers or active days, so dust cannot fake a history.

**Declined** when any of these holds. The first six are checked together and all that apply are returned, most
serious first; the rest are checked in order after them:

| Reason | Rule |
|---|---|
| `written_off` | The merchant has a write-off |
| `advance_exists` | An advance is still open |
| `wash_share` | More than 30% of volume is wash |
| `too_few_sales` | Fewer than 10 sales in 30 days |
| `too_few_payers` | Fewer than 5 distinct payers |
| `payer_concentration` | One payer is more than 50% of volume |
| `insufficient_history` | The merchant meets no tier's sales and active-days thresholds |
| `prior_delinquency` | A past advance went delinquent, which drops one tier, and the merchant was already tier C |
| `volume_too_low` | The principal would be under 0.05 tUSD8 because of the merchant's volume |
| `pool_capacity` | The principal would be under 0.05 tUSD8 because of the pool's cash or caps |

**Tiers** need both the sales count and the active days:

| Tier | Sales (30 d) | Active days | Advance | Fee | Holdback | Term |
|---|---:|---:|---:|---:|---:|---:|
| A | 40+ | 7+ | 20% of organic volume | 6% | 10% | 60 days |
| B | 20+ | 4+ | 15% | 9% | 15% | 45 days |
| C | 10+ | 2+ | 10% | 12% | 20% | 30 days |

Organic volume is 30-day volume minus wash volume. The principal is the smallest of: that share of organic volume,
the per-merchant cap, the pool's idle cash, the room under total exposure, and the room under today's cap. It is
rounded down to 0.01 tUSD8. Terms are clamped to the pool's current on-chain bounds before signing.

**Signing.** Before signing, the agent asks the pool for its own `hashOffer` of the terms and refuses if it differs
from the agent's digest. It refuses to sign at all if its key is missing, revoked, expired or not the pool's agent,
or if the index is more than 30 blocks behind. A merchant asking again within the hour gets the same offer back.

**Rationale.** NEAR AI Cloud writes a two-to-three-sentence explanation from the features and the decided terms. It
cannot change the terms. Every number in its text must match a number the agent decided or computed, and a
decline must name its main reason; otherwise the text is thrown away and a template is used. The template is also
used when the model is slow, down, over its daily budget of 200 calls, or cut off. The model is
`anthropic/claude-haiku-5-5`, chosen by benchmark: it passed 20 of 20 at a 1,000-token limit with a 95th-percentile
latency of 7.6 s. A stronger model scored the same at 16 times the cost.

---

## Agent API

The agent listens on port 8787 inside its container.

| Route | What it does |
|---|---|
| `GET /health` | Index status (`ok`, `stale`, `rpc_down`), safe head, lag, and the agent key's status (`ok`, `expiring`, `expired`, `revoked`, `mismatch`, `missing`) |
| `POST /offers` | Request an offer. The body is `{merchant, request: {merchant, issuedAt, requestId}, signature}`, where the merchant signs the request as EIP-712 typed data (domain `"Ahead Offers"`, version `1`). Requests older than 5 minutes or replayed are refused |
| `GET /offers/:merchant` | The merchant's current open offer, if any |
| `GET /decisions?limit=` | The public decision log: features, terms, reasons, rationale, offer hash, and the acceptance transaction once the offer is accepted (1 to 100 entries) |
| `GET /merchants/:address/features` | A merchant's scored features and the tier it reaches now, without a decision, plus the tier table |
| `GET /merchants/:address/sales?limit=&before=` | The merchant's sales, newest first: order, payer, amount, holdback and transaction. Up to 100 per page; `next` is the cursor for the page after |
| `GET /merchants/:address/advance` | The merchant's latest advance: terms, amount repaid and remaining, status, the acceptance transaction, and every repayment with the sale that made it. `null` if it never had one |
| `GET /merchants/:address/days?days=` | Sales and their volume per UTC day for the last 1 to 90 days (35 by default), counting only sales of at least 0.01 tUSD8 |
| `GET /payers/:address/purchases?limit=&before=` | What one wallet bought through the checkout, newest first: the shop each purchase paid and, if that shop had an advance open, the repayment it made (advance, amount, principal and fee). Paged like the sales |
| `GET /controls?limit=` | The owner's actions on the pool from its own events (agent set or revoked, pause, unpause, limits, write-off, ownership), newest first, each marked `by: "watchdog"` when the watchdog's session key sent it |
| `GET /watchdog` | The pool owner's smart account, the watchdog's session (key, functions it may call, window, revoked, gas deposit), its rules, and every action it took with its transaction |
| `GET /pool?limit=` | The pool's ledger, newest first (deposits, withdrawals, advances paid out, repayments), and totals over its whole history, including what came back through sales split into principal and fee income exactly as the pool splits it |

Every sale row (`/merchants/:address/sales`, `/payers/:address/purchases`) carries `repayment`: the advance its holdback
repaid and the principal and fee parts, or `null` when no advance was open.

Examples, against the live agent:

```bash
curl -s https://api.ahead.samu3l.online/health
# {"safeHead":5349584,"cursors":{"ahead":5349584,"tusd8":5349584},"lag":0,"status":"ok","agent":"ok"}

# Mama's Provisions: its current advance, every repayment tied to the sale that made it
curl -s https://api.ahead.samu3l.online/merchants/0x93abb2B23159f3180257BEa2e35a46BAE18574d7/advance

# What a buyer bought, and which purchases repaid an advance
curl -s "https://api.ahead.samu3l.online/payers/0x87DAA11c060F480ad38d5367771D1C151C652223/purchases?limit=5"

# The latest decision: features read, terms or decline reasons, rationale, the block it read
curl -s "https://api.ahead.samu3l.online/decisions?limit=1"
```

`/decisions`, `/pool`, the purchases and the three merchant reads include `asOfBlock`, the last block the indexer has fully read, and serve
nothing from past it. The merchant reads are limited to 240 a minute per IP, since the web app polls them.
Offer requests are limited to 3 an hour per merchant and 30 an hour in total. Bodies over 4 KB are refused, every
body is validated, and browsers are allowed only from the configured origins. Logs redact secret fields.

---

## Platform integration

How each piece of the QDay Aevum stack is used, and what it constrains.

| Piece | How Ahead uses it | Constraint |
|---|---|---|
| **Aevum testnet** (chain 44005) | Both contracts live here; every sale, advance and repayment is an Aevum transaction. The agent indexes the chain itself through the RPC, two blocks behind the head, and rewinds a margin on every restart in case of a reorg | One public RPC: the agent caps its own request rate and opens a circuit breaker when it fails |
| **tUSD8 and EIP-3009** | The buyer signs one `ReceiveWithAuthorization` message. `AheadCheckout.payWithAuthorization` pulls the payment and, in the same call, sends the holdback to the pool (`AheadPool.recordRepayment`) and the rest to the shop. A relayer submits it, so the buyer needs no tQDAY for gas | The relayer is a server wallet with a daily transaction cap and a per-IP limit |
| **EIP-712** | Offers are typed data with domain `"Ahead"`, bound to the chain ID and the pool address, with a nonce and a 1-hour lifetime. Offer requests (`"Ahead Offers"`) and shop profiles (`"Ahead Shops"`) are signed by the shop's own wallet | Wallets show the typed data; the app explains it in plain words next to the button |
| **Scoped, expiring agent key** | `setAgent` gives the agent key a 14-day permission; `revokeAgent` ends it at once. The key can only sign offers, and `acceptOffer` checks each one against per-shop, per-day and total caps and fee, holdback and term bounds | The offer-signing key stays an externally owned account: the live pool checks it with `ECDSA.recover` |
| **ERC-4337 v0.7 smart account and session keys** | The pool's owner is `AheadAccount` on Aevum's canonical EntryPoint. The root key keeps full control; the watchdog agent holds a session key scoped to `revokeAgent` and `pause` on the pool, with a 30-day window the EntryPoint enforces. The agent service signs the UserOperation and submits it with `handleOps` | No public bundler or paymaster on Aevum, so the service bundles its own operations and the account prefunds its gas in the EntryPoint |
| **`@aevum-kit/aevum`** | Chain config, ABIs, EIP-3009 helpers and the deployment addresses, shared by the contracts' scripts, the agent and the web app | |
| **Blockscout explorer** | Every amount links to its transaction. The Agent page's control actions (revoke, set, pause) come from the pool's own events, each linked to its transaction; if the agent service can't list them, the page reads them from the explorer's API | Explorer links exist only on Aevum testnet, not on a local fork |
| **QDay faucet** | Linked from every page, for tQDAY and tUSD8 | Testnet only |
| **NEAR AI Cloud** | Writes the decision's plain-language rationale. The terms come from a fixed policy; a rationale that misstates them is thrown away for a template, so the model can't change a number, and text in the request can't steer an offer | Without a key every rationale is the template |

---

## Environment variables

The full lists, with defaults, are in [`agent/.env.example`](agent/.env.example) and [`web/.env.example`](web/.env.example).

| Variable | Where | What it does |
|---|---|---|
| `RPC_URL`, `CHAIN_ID` | agent | The chain to index and sign for (`https://rpc-test.qday.info`, `44005`) |
| `TOKEN_ADDRESS`, `POOL_ADDRESS`, `CHECKOUT_ADDRESS`, `DEPLOY_BLOCK` | agent | Override the deployment (defaults come from `packages/aevum/src/addresses.ts`) |
| `AGENT_PRIVATE_KEY` | agent | The offer-signing key. Without it the service only indexes and offers are refused. Never logged |
| `NEARAI_API_KEY`, `NEARAI_MODEL` | agent | The rationale writer. Optional |
| `CORS_ORIGINS`, `TRUSTED_IP_HEADER` | agent | Browser origins allowed to call the API; the header with the client IP behind a proxy |
| `DB_PATH`, `PORT`, `LOG_LEVEL`, `ERRORS_LOG`, `DISCORD_WEBHOOK_URL` | agent | Storage, port, logs and optional alerts |
| `CONFIRMATIONS`, `REORG_MARGIN`, `RPC_TIMEOUT_MS`, `RPC_RETRIES`, `BREAKER_FAILURES` | agent | Sync safety and RPC resilience (defaults 2, 20, 10 s, 3, 5) |
| `NEXT_PUBLIC_NETWORKS` | web | `aevum`, `fork` or `local`; the first is the default |
| `NEXT_PUBLIC_CHECKOUT_AEVUM` | web | The checkout address |
| `NEXT_PUBLIC_AGENT_URL` | web | The agent API (`https://api.ahead.samu3l.online`) |
| `NEXT_PUBLIC_MERCHANT_GOOD`, `NEXT_PUBLIC_MERCHANT_WASH` | web | The two demo shops, named on screen |
| `NEXT_PUBLIC_DEMO_VIDEO_URL`, `NEXT_PUBLIC_WC_PROJECT_ID` | web | Optional: the demo video link, WalletConnect |
| `OWNER_ACCOUNT`, `WATCHDOG_PRIVATE_KEY`, `WATCHDOG_DAILY_PRINCIPAL` | agent | The pool owner's smart account, the watchdog's session key (never logged), and the 24-hour principal that trips it (default 1.5 tUSD8) |
| `RELAYER_PRIVATE_KEY`, `RELAYER_DAILY_TX_LIMIT` | web, server only | The gasless relayer's test wallet and its daily cap |

---

## Business model and roadmap

**Who it is for.** Small shops that already take stablecoin payments and have no credit history a bank will read,
starting where the finance gap is widest (Nigeria and other emerging markets, see [The problem](#the-problem)).

**How it earns.** The shop pays one flat fee per advance (3% to 12%, by tier), taken only from sales. Today the
whole fee goes to lenders. In production a protocol share of the fee (for example a fifth) funds the agent and the
checkout; lenders keep the rest. There is no fee on the checkout itself, so a shop has no reason to route around it.

**How it reaches shops.** Through the checkout: any payment app, marketplace or point-of-sale that settles in
stablecoins can embed `AheadCheckout`, and its shops become eligible as their sales build up. The payment provider
earns a referral share of the fee, the way card processors are paid for Stripe and Shopify Capital.

**Roadmap to mainnet**

1. ~~Owner as a smart account~~ (done: `AheadAccount`, with the watchdog's session). Next: a multisig root and a
   timelock on `setLimits`.
2. The offer-signing agent as a session key on a smart account, which needs the pool to accept ERC-1271 signers (a
   new pool version).
3. Merchant identity at the QDay level, so a shop can't take an advance and move its sales to another checkout.
4. Multi-hop wash detection (follow funding through intermediaries), and sales from other checkouts as history.
5. An audit of both contracts, then mainnet with caps raised in steps as repayment data builds up.
6. Repeat advances that grow with each one repaid on time, and lender tranches by tier.

---

## Project layout

```
contracts/          Foundry: AheadCheckout, AheadPool, AheadAccount, tests, deploy scripts
agent/              Agent service (indexer, underwriter, API) and the demo scripts
  src/demo/         wallets, fund, register, sales, daily, recycle, wash-setup, deposit
packages/aevum/     Chain config, ABIs and addresses shared by agent, web and examples
web/                Next.js app (shop, sell, merchant, lend, agent, simulator pages) and the gasless relayer
  src/sim/          Simulator engine: in-tab EVM, scenarios, invariants, headless suite
examples/           TypeScript examples: check a wallet, pay a shop gaslessly, read payments
tools/              Shanghai opcode check, published-numbers check, mutation test, ABI and simulator-bytecode export
docs/               Aevum deploy runbook, simulator world model
REAL_VS_SIMULATED.md  What in the simulator is production code and what is a stand-in
```

---

## Run it locally

You need Node 24, [pnpm](https://pnpm.io/installation), [Foundry](https://book.getfoundry.sh/getting-started/installation)
and Docker (for the agent container).

```bash
make install    # Solidity libraries and JS packages
make check      # build, Shanghai check, contract, fork, agent and web tests, typecheck, published numbers
```

**A full run on a local fork of Aevum** (chain `440050`, real tUSD8, nothing sent to the testnet):

```bash
make fork                                                  # terminal 1
```

```bash
pnpm --filter agent demo:wallets                           # demo wallets in ~/.ahead/demo-wallets.json
make deploy-fork AGENT_ADDRESS=<agent address printed above>
```

Export `POOL_ADDRESS` and `CHECKOUT_ADDRESS` from the deploy output (the scripts read Aevum's addresses from
`packages/aevum` only on Aevum). Then fund the demo wallets, register two merchants, and make sales.
merchant-good sells to six independent buyers; merchant-wash funds its own buyers and sells to them:

```bash
pnpm --filter agent demo:fund --network fork
pnpm --filter agent demo:register --network fork
pnpm --filter agent demo:sales --network fork --merchant good --count 6 --run day-1
pnpm --filter agent demo:wash-setup --network fork
pnpm --filter agent demo:sales --network fork --merchant wash --count 10 --run wash-1
pnpm --filter agent demo:deposit --network fork
```

Every demo script is safe to re-run: funding tops up, registration and sales skip what is done. On Aevum each
script prints its plan and sends nothing without `--yes`.

**The agent** reads its settings from a `.env` at the repo root (see [`agent/.env.example`](agent/.env.example)).
For Aevum, `RPC_URL` and `CHAIN_ID` are enough to index. For offers add `AGENT_PRIVATE_KEY`, and optionally
`NEARAI_API_KEY` and `NEARAI_MODEL` (without them every rationale uses the template). On the fork, also set
`POOL_ADDRESS`, `CHECKOUT_ADDRESS` and `DEPLOY_BLOCK`, and add the fork override, which points the container at
`make fork`:

```bash
docker compose -f docker-compose.yml -f docker-compose.fork.yml up -d --build
```

```bash
curl -s localhost:8787/health
```

On Aevum, plain `docker compose up -d --build` is enough. `AGENT_PORT` changes the host port if 8787 is taken.

**The web app.** Copy [`web/.env.example`](web/.env.example) to `web/.env.local` and set the checkout address, the
two demo merchants' addresses and a relayer key (a fresh test wallet with a little tQDAY). The app looks for the
agent at `http://localhost:18787` unless `NEXT_PUBLIC_AGENT_URL` says otherwise, so either run the agent with
`AGENT_PORT=18787` or point `NEXT_PUBLIC_AGENT_URL` at it. Add the app's origin to the agent's `CORS_ORIGINS`
(for example `http://localhost:3000`), then:

```bash
pnpm --filter web dev
```

---

## Tests

| Suite | Command | What it covers |
|---|---|---|
| Contracts | `make test` | 132 tests, including 20 for `AheadAccount` (root, session scope, expiry, revoke, no self-grant, the ownership escape hatch): split conservation (fuzzed), nonce binding, order idempotency, access control, one test per `acceptOffer` check, cross-chain replay, every state transition, donation attack, reentrancy, pause, edge amounts, and invariants over random sequences of deposit, withdraw, accept, repay, prepay, donate and write-off |
| Contracts on a fork of Aevum | `make test-fork` | 8 tests: the checkout and pool against the real tUSD8 and its EIP-3009, and the smart account against the live pool and the real EntryPoint |
| Agent, unit and local chain | `pnpm --filter agent test` | 143 tests: indexer (chunking, resume, reorg margin, breaker), features, policy, signing, rationale checks, API auth and limits, the watchdog, demo scripts on anvil (needs Foundry) |
| Web | `pnpm --filter web test` | 77 tests: amount formatting, early repayment, the Advance Ticket and repayment meter, merchant and shop data, pool and share-price maths, explorer links, the landing replay |
| Simulator | `make test-sim` | 100 tests: each of the page's 30 tries and 42 follow-up buttons gives its expected answer; 20 longer scenarios (expected codes and end states); byte-for-byte reproducibility from a seed; and a random sweep of 40 seeds × 30 actions with all 10 invariants checked after every step |
| Agent end to end on a fork | `pnpm --filter agent test:fork` | 2 tests, slow (every call reads Aevum's public RPC). The real agent stack: 8 days of sales, a tier A offer for merchant-good, merchant-wash declined for wash trading, the offer accepted on-chain and repaid through sales, and the decision log, offers table and chain all agreeing |

`make mutation` breaks the contracts' rules on purpose, one at a time (87 of them: every check, access rule and
reentrancy guard, and the key sums), and confirms a test fails: 86 do. The other is a redundant guard: a signature that
recovers to no one already matches neither the root key nor any session.

The fork suites read Aevum's public RPC. If it is slow or one of its nodes is down they can time out: run them again.
`make check` runs them last, so everything else has already been checked.

The counts above are checked in CI by [`tools/check-claims.mjs`](tools/check-claims.mjs), so they can't go out of date.

---

## Static analysis (Slither)

Slither 0.11.6, run with `make slither` over `AheadPool`, `AheadCheckout` and `AheadAccount` (libraries, tests, scripts
and mocks excluded). 102 detectors, 16 results, none of them a defect. On `AheadPool` (6):

| Detector | Where | Verdict |
|---|---|---|
| `incorrect-equality` (2) | `_checkOffer`: `s == Status.Active`, `s == Status.WrittenOff` | False positive. The detector targets strict equality on balances or time; these compare an enum. |
| `timestamp` (3 of 4) | `markDelinquent`, `writeOff`, `_checkOffer` | Intended. The comparisons are on a 7-day grace period, terms of 7 to 90 days, a 1-hour offer lifetime and a 14-day agent permission. A block producer can shift a timestamp by seconds, which cannot change any of these outcomes in a useful way. |
| `cyclomatic-complexity` (1) | `_checkOffer` (19) | Intended. It is the list of `acceptOffer` checks in order, one branch each, and each has its own test. |

On `AheadAccount` (10):

| Detector | Where | Verdict |
|---|---|---|
| `arbitrary-send-eth` (1), `low-level-calls` (2), `calls-loop` (1), `reentrancy-events` (1) | `_call`, `validateUserOp`, `executeBatch` | Intended. Making any call its root asks for is what a smart account does; only the EntryPoint or the root can reach it, and a session can only reach its own target with no value. |
| `unused-return` (2) | `_validate`, `isValidSignature` | Intended. `tryRecover`'s third value is only detail about the error; the error itself is checked. |
| `uninitialized-local` (1) | `_validate`: `bool allowed` | Intended. It starts false, so anything not on the list is refused. |
| `timestamp` (1 of 4) | `addSession` | Intended. It refuses a session that has already ended. |
| `redundant-statements` (1) | `validateUserOp`: `ok;` | Harmless. It marks the send's result as deliberately ignored: the EntryPoint checks the deposit itself. |

`AheadCheckout` had no findings.

**Tests and static analysis are not an audit.** These contracts have not been audited and run on testnet only.

---

## Known limits

- **Smart accounts go further than we took them.** The pool's owner is an ERC-4337 smart account with a scoped
  watchdog session, but the offer-signing agent still signs with a plain key: the live pool checks offers with
  `ECDSA.recover`. A pool version that also accepts smart-account (ERC-1271) signatures would let the underwriter
  itself be a session key, with its own on-chain spending limit per session, and the same pattern would fit lenders
  (a keeper session that may only deposit, within a daily cap) and merchants (a session that may only accept offers
  within terms the shop set). We knew this was possible and that it would make Ahead stronger, but the challenge
  window didn't leave time to explore it. Until then the agent's key is bounded by the pool itself: per-shop,
  per-day and total caps, a 14-day permission, instant revocation, and the watchdog.
- **A merchant can avoid the holdback** by sending customers to a different checkout. Advances are sized at a
  fraction of organic volume, delinquency is flagged publicly, and a write-off is a permanent decline. Closing this
  fully needs merchant identity at the QDay level. Stripe Capital accepts the same exposure with merchants who could
  move to another processor.
- **Wash detection is one hop.** It catches buyers the merchant funded directly; a chain of intermediaries is not
  followed. It also only sees funding from 7 days before the deploy onward.
- **One root key.** The owner is a smart account, but its root is still one key. A multisig root and a timelock on
  limit changes are next. The owner can pause and write off, but cannot move funds.
- **No public bundler on Aevum.** The watchdog submits its own UserOperations; if the agent service is down, the
  root key can still revoke the agent directly through the account.
- **One agent service.** If it is down, the checkout and repayments keep working; merchants just cannot get new
  offers. The relayer's rate limits are in memory and do not hold across serverless instances.
- **Testnet only.** Limits are sized for a 5 tUSD8 testnet budget.

---

## Provenance

What in this repository came from where, so the work done in the challenge window is easy to tell apart.

| | |
|---|---|
| Starting point | The [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) by QDay, imported unchanged as the first commit (`b7255d4`, 28 Nov 2026). It brought a single-merchant `Checkout.sol`, the gasless relayer route, the `@aevum-kit/aevum` package, example scripts and a starter web app |
| Written for Ahead | Everything after that commit, 28 Nov to 10 Dec 2026: `AheadPool` and the multi-merchant `AheadCheckout` with its holdback split, the `AheadAccount` smart account, all 132 contract tests, the agent service (indexer, underwriter, decision log, HTTP API, demo scripts), the web app's pages and design system, and the landing page. About 27,000 lines added to the kit, not counting generated files |
| On chain | Deployed by the team's deployer `0x4B11611CF7C90aEc2003721d71107d7E1cBf37c2` at block `4531473` (30 Nov 2026); every sale, advance and repayment shown in the app is a real Aevum testnet transaction |
| Libraries | OpenZeppelin Contracts and forge-std (git submodules); Next.js, wagmi, RainbowKit, viem and React Query from npm. Licenses in [NOTICE.md](NOTICE.md) |
| Rationale text | The agent's plain-language explanations come from an LLM through NEAR AI. The LLM only writes the explanation; the terms come from a fixed policy, and an explanation that gets the terms wrong is thrown away and replaced by a template |
| Research | Every figure on the landing page and in this README links to its source, listed in [`web/src/lib/landing.ts`](web/src/lib/landing.ts) and checked against the source on 8 Dec 2026 |
| AI assistance | Built with Claude Code as a coding assistant. Product decisions, the design, testing and every on-chain transaction were the team's |

---

## Credits and license

Ahead is built on the [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) by QDay, whose checkout,
gasless relayer, `@aevum-kit/aevum` package and examples it reuses. MIT licensed: see [LICENSE](LICENSE) and
[NOTICE.md](NOTICE.md).
