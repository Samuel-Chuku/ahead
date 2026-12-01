# Deploying Ahead to Aevum testnet (chain 44005)

A step-by-step runbook. Every step that sends a transaction to Aevum is marked **sends**. Each command
is idempotent where it can be: re-running `demo:*` scripts tops up or skips instead of repeating.

Budget (design doc Section 18): **5 tUSD8 and 1 tQDAY in total**, all held by the deployer wallet first.

| Item | tUSD8 | tQDAY |
|------|------:|------:|
| `demo:fund` plan (step 2) | 4.8 | 0.67 |
| Contract deploy (step 3, ~5M gas at 1 gwei) | 0 | ~0.01 |
| Reserve for re-takes | 0.2 | ~0.32 |

Measured on the fork: a relayed sale uses about 134,000 gas, so 0.000134 tQDAY at Aevum's 1 gwei.

## 0. Before you start

- `make install` has been run, Foundry is installed, and `make check` passes.
- The demo wallets exist: `pnpm --filter agent demo:wallets` writes `~/.ahead/demo-wallets.json`
  (mode 600, outside the repo) and prints the addresses. **That file is the only copy of those keys: back it
  up.** Note the `agent` address; it is `AGENT_ADDRESS` below.
- Aevum's public RPC sometimes times out. If a script stops with "took too long to respond", run it again.

## 1. Import the deployer key into a Foundry keystore

The deployer is your faucet wallet. Its key goes into an encrypted keystore, never into an env file:

```bash
cast wallet import ahead-deployer --interactive
```

Check the address and that it holds the budget:

```bash
cast wallet address --account ahead-deployer
```

```bash
cast balance $(cast wallet address --account ahead-deployer) --ether --rpc-url https://rpc-test.qday.info
```

```bash
cast call 0x456569838f1d43009A91ebA4263147Afd7233483 "balanceOf(address)(uint256)" $(cast wallet address --account ahead-deployer) --rpc-url https://rpc-test.qday.info
```

You need at least 4.8 tUSD8 (4800000 raw) and about 0.7 tQDAY.

## 2. Fund the demo wallets

Dry run first. It reads balances and prints exactly what it would send, then stops:

```bash
pnpm --filter agent demo:fund --network aevum
```

Check every line. Then **sends**: the deployer legs go through `cast send --account ahead-deployer` (cast asks
for the keystore password; set `DEPLOYER_ACCOUNT` if you named it differently), then treasury tops up
buyer-1..6 to 0.3 tUSD8 each with the treasury key from the wallet file:

```bash
pnpm --filter agent demo:fund --network aevum --yes
```

Re-running only sends what is still missing.

While the faucet only gives 1 tUSD8 a day, `--plan lean` starts the demo history first: buyers 0.15 tUSD8 each (via
treasury), then merchant-wash 0.3, lender later. It sends only what the deployer holds and prints what is still
owed; set `DEPLOYER_ADDRESS` first (fish: `set -gx DEPLOYER_ADDRESS (cast wallet address --account ahead-deployer)`).
Then `pnpm --filter agent demo:daily --network aevum --yes` once a day builds merchant-good's selling history.

## 2b. Deposit the lender's funds into the pool

An offer can only be accepted if the pool holds enough idle cash, so the lender's 2.5 tUSD8 has to be
deposited. Do this once the full plan has funded the lender (`demo:fund --network aevum --yes` without
`--plan lean`). The deposit goes from the wallet file, so the lender's key never goes on a command line.

Dry run first (reads only):

```bash
pnpm --filter agent demo:deposit --network aevum
```

It shows the lender's balance, its pool shares, the pool's idle cash and the plan (approve, then deposit).
Then **sends** (2 transactions from the lender wallet):

```bash
pnpm --filter agent demo:deposit --network aevum --yes
```

Expect `Done: +2.5 shares` and idle cash `0 -> 2.5 tUSD8`. The default amount is the lender's whole balance, so
re-running sends nothing; `--amount 1.5` deposits less. It refuses if the pool is paused.

## 3. Deploy the contracts

**Sends.** Deploys the pool, then the checkout, then `setCheckout` and `setAgent(AGENT_ADDRESS)`. The
deployer becomes the pool owner. The script refuses an anvil account as agent on Aevum.

```bash
make deploy-aevum ACCOUNT=ahead-deployer AGENT_ADDRESS=<agent address from demo:wallets>
```

Copy the `AheadPool`, `AheadCheckout` and `owner` addresses from the output. The deploy block is the block of
the first transaction (the pool creation):

```bash
jq -r '.receipts[0].blockNumber' contracts/broadcast/Deploy.s.sol/44005/run-latest.json | xargs cast to-dec
```

(The script also prints `deployBlock`, the block it simulated against, which is at or just before that
block. Either is safe as the indexer's start.)

## 4. Check the contracts on the explorer and verify the source

Both addresses should show contract code:

```bash
cast code <AheadPool> --rpc-url https://rpc-test.qday.info | head -c 20
```

```bash
cast code <AheadCheckout> --rpc-url https://rpc-test.qday.info | head -c 20
```

The explorer is Blockscout (`https://explorer-test.qday.info/api/v2/stats` answers; backend v6.9.2-beta,
with verification on and solc v0.8.24 available). Verify both contracts (this publishes the source, which
is the point). Run from `contracts/`:

```bash
cd contracts && forge verify-contract <AheadPool> src/AheadPool.sol:AheadPool --rpc-url https://rpc-test.qday.info --verifier blockscout --verifier-url https://explorer-test.qday.info/api/ --compiler-version 0.8.24 --evm-version shanghai --num-of-optimizations 200 --constructor-args $(cast abi-encode "constructor(address,address)" 0x456569838f1d43009A91ebA4263147Afd7233483 <owner>) --watch
```

```bash
cd contracts && forge verify-contract <AheadCheckout> src/AheadCheckout.sol:AheadCheckout --rpc-url https://rpc-test.qday.info --verifier blockscout --verifier-url https://explorer-test.qday.info/api/ --compiler-version 0.8.24 --evm-version shanghai --num-of-optimizations 200 --constructor-args $(cast abi-encode "constructor(address)" <AheadPool>) --watch
```

Then open `https://explorer-test.qday.info/address/<AheadPool>` and check it shows the verified source.

## 5. Record the addresses

In `packages/aevum/src/addresses.ts`, fill the `aevum` slot:

```ts
aevum: {
  token: TUSD8_ADDRESS,
  pool: "<AheadPool>",
  checkout: "<AheadCheckout>",
  deployBlock: <deploy block>n,
},
```

In `web/.env.local` (git-ignored):

```
NEXT_PUBLIC_CHECKOUT_AEVUM=<AheadCheckout>
NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM=<deploy block>
```

The agent and the demo scripts read the `aevum` slot, so no address env vars are needed after this.
Commit `addresses.ts`. If you want the deploy record in the repo too,
`git add -f contracts/broadcast/Deploy.s.sol/44005/run-latest.json`.

## 6. Smoke test: 3 sales, indexer catches up, `/health` is ok

Start the agent against Aevum. Put this in `.env` at the repo root (git-ignored):

```
RPC_URL=https://rpc-test.qday.info
CHAIN_ID=44005
```

```bash
docker compose up -d --build
```

The first start backfills 7 days of tUSD8 transfers (604,800 blocks, about 605 `eth_getLogs` calls). On the
fork this took 8 to 9 minutes; `/health` says `"stale"` until it is done. Watch it:

```bash
curl -s localhost:8787/health
```

Once it says `"status":"ok"`, register both merchants and make 3 gasless sales (**sends**, from the
merchant and relayer wallets):

```bash
pnpm --filter agent demo:register --network aevum --yes
```

```bash
pnpm --filter agent demo:sales --network aevum --merchant good --count 3 --run aevum-smoke-1 --yes
```

Each sale's tx hash is printed; check one on the explorer. Within a few seconds (2 confirmations at
~1 s blocks plus the 5 s tick) the indexer has them:

```bash
curl -s localhost:8787/health
```

```bash
docker compose exec agent node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('/data/ahead.sqlite',{readOnly:true});console.log(d.prepare('select count(*) n, sum(amount) raw from sales').get())"
```

Expected: `"status":"ok"`, lag at most a few blocks, and `n: 3`. Re-running the same `--run` label makes no
new payments.

## 6b. Turn on offers (agent key and rationale model)

Until the agent has its signing key, `/health` shows `"agent":"missing"` and every offer request is refused.
These commands work in fish and bash. Add the key to the repo-root `.env` (git-ignored) straight from the wallet
file, without printing it:

```bash
node -e 'const w=require(process.env.HOME+"/.ahead/demo-wallets.json").wallets;process.stdout.write("AGENT_PRIVATE_KEY="+w.agent.privateKey+"\n")' >> .env
```

Add the rationale model (benchmarked choice) and copy the NEAR AI key from `agent/.env`, again without printing it:

```bash
echo "NEARAI_MODEL=anthropic/claude-haiku-5-5" >> .env
```

```bash
grep '^NEARAI_API_KEY=' agent/.env >> .env
```

```bash
chmod 600 .env
```

Then restart the agent on the new image, and check that `/health` shows `"agent":"ok"`:

```bash
docker compose up -d --build --force-recreate
```

```bash
curl -s localhost:8787/health
```

## 7. Refresh the agent (on 9 or 10 Dec)

The agent can sign offers for 14 days after `setAgent`. The deploy on 30 Nov set it to expire around 14 Dec,
which is during judging (12–14 Dec) and before Demo Day (15 Dec). On **9 or 10 Dec**, call `setAgent` again
(**sends**, from the owner keystore). The new expiry is 14 days from that block, around 23–24 Dec.

```bash
cast send 0xb3FadD8979dAa3BbE434cedB8aaCE8A104D668EA "setAgent(address)" 0xd3C0e8FC0f70531890Beb2E95A9Ef34fea85dd5E --account ahead-deployer --legacy --rpc-url https://rpc-test.qday.info
```

Check the new expiry (prints the date in UTC):

```bash
date -u -d @(cast call 0xb3FadD8979dAa3BbE434cedB8aaCE8A104D668EA "agentExpiry()(uint64)" --rpc-url https://rpc-test.qday.info | cut -d' ' -f1)
```

(In bash, write `$(…)` instead of `(…)`.) Within 60 s the agent re-reads it, and `/health` goes from
`"agent":"expiring"` (shown from the day before expiry) back to `"agent":"ok"`.

`setAgent` also clears a revocation. If you have revoked the agent on purpose, do not run this step.

## If something goes wrong

- **A demo script stops halfway.** Run it again: funding tops up, registration and sales skip what is done.
- **"gas price … is above MAX_GAS_PRICE_GWEI".** The scripts refuse to pay more than 5 gwei (Aevum is at
  1 gwei). Find out why before raising `MAX_GAS_PRICE_GWEI`.
- **`/health` says `rpc_down`.** Five RPC failures in a row opened the breaker; it retries after 30 s on its own.
- **A contract bug.** Pause the pool (`cast send <AheadPool> "pause()" --account ahead-deployer --legacy
  --rpc-url https://rpc-test.qday.info`); repayments and withdrawals keep working. See design doc Section 14.
- **The index looks wrong.** It is a cache: `docker compose down -v` deletes it, and the next start rebuilds it
  from chain.
