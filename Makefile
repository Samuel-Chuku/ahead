# Ahead. Run `make help` for the list.
SHELL := /bin/bash
.DEFAULT_GOAL := help

AEVUM_RPC   ?= https://rpc-test.qday.info
LOCAL_RPC   ?= http://127.0.0.1:8545
# Own port, so wallets can hold it next to an existing "Localhost 8545" / anvil network
# (MetaMask refuses two networks with the same RPC URL).
FORK_PORT   ?= 8555
FORK_RPC    ?= http://127.0.0.1:$(FORK_PORT)
TUSD8       := 0x456569838f1d43009A91ebA4263147Afd7233483
# tUSD8's master minter. Only used on a local fork, where anyone can impersonate it.
TUSD8_MM    := 0x4d4b7031D35B74215bebe33F6AF6e682Ea99d0b1
# anvil's first default account (public test account, local chains only).
ANVIL_0     := 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
# anvil's second default account: the default offer-signing agent, on local chains only.
ANVIL_1     := 0x70997970C51812dc3A010C7d01b50e0d17dc79C8
AMOUNT      ?= 100
# `make fork` runs under its own chain ID so wallets and signatures never mix it up with the real testnet.
FORK_CHAIN  := 440050

.PHONY: help install build test test-fork test-sim mutation check anvil fork deploy-local deploy-fork deploy-aevum deploy-account mint deal slither dev

help: ## Show this list
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  \033[36mmake %-14s\033[0m %s\n", $$1, $$2}'

install: ## Fetch Solidity libs and JS packages
	git submodule update --init --recursive
	pnpm install

build: ## Compile contracts and check they are Shanghai-safe
	cd contracts && forge build
	node tools/check-shanghai.mjs contracts/out

test: ## Unit tests (local, no network)
	cd contracts && forge test --no-match-path 'test/fork/*' -vv

# FORK_URL=$(FORK_RPC) runs them against `make fork` (chain 440050) instead of forking Aevum in-process.
# Forks start a few blocks behind the head: the public RPC is several nodes, and one that hasn't reached the newest
# block yet refuses to fork from it. A young local chain is forked from its head.
FORK_URL    ?= $(AEVUM_RPC)
# The public RPC can be slow: wait up to two minutes for an answer.
export ETH_RPC_TIMEOUT ?= 120
fork_block   = $$(n=$$(cast block-number --rpc-url $(1)); test $$n -gt 20 && echo $$((n - 20)) || echo $$n)
test-fork: ## Tests against the real tUSD8 on a fork of Aevum (no funds needed). FORK_URL to override
	cd contracts && forge test --match-path 'test/fork/*' --fork-url $(FORK_URL) --fork-block-number $(call fork_block,$(FORK_URL)) --fork-retries 10 --rpc-timeout $(ETH_RPC_TIMEOUT) -vv

check: build test ## Contracts (unit and fork), typecheck, agent and web tests, and the numbers we publish
	pnpm -r typecheck
	pnpm --filter agent test
	pnpm --filter web test
	node tools/check-claims.mjs
	$(MAKE) test-fork

test-sim: ## The simulator's headless suite (a few minutes)
	pnpm --filter agent test:sim

mutation: ## Break each contract rule on purpose and check a test fails (about 2 minutes)
	python3 tools/mutation-test.py

anvil: ## Empty local chain (31337) with Aevum's EVM rules
	anvil --hardfork shanghai

fork: ## Local copy of Aevum testnet on 127.0.0.1:8555 (chain 440050)
	anvil --fork-url $(AEVUM_RPC) --fork-block-number $(call fork_block,$(AEVUM_RPC)) --hardfork shanghai --chain-id $(FORK_CHAIN) --port $(FORK_PORT)

# --slow sends one transaction at a time. Without it, forge --unlocked on anvil sometimes leaves a nonce
# gap and the deploy hangs forever (2 in 10 runs).
deploy-local: ## Deploy MockUSD8 + AheadPool + AheadCheckout to `make anvil` (AGENT_ADDRESS optional)
	cd contracts && AGENT_ADDRESS=$${AGENT_ADDRESS:-$(ANVIL_1)} forge script script/Deploy.s.sol --rpc-url $(LOCAL_RPC) --broadcast --slow --unlocked --sender $(ANVIL_0)

# Deploy from a random address nobody has the key for (anvil impersonates it), not from a public
# anvil account. Otherwise the fork's contract addresses could be claimed on the real testnet by
# anyone holding that public key.
deploy-fork: ## Deploy AheadPool + AheadCheckout (real tUSD8) to `make fork` (AGENT_ADDRESS optional)
	@test "$$(cast chain-id --rpc-url $(FORK_RPC))" = "$(FORK_CHAIN)" || (echo "This only works on 'make fork'." && exit 1)
	@DEPLOYER=$$(cast to-check-sum-address 0x$$(openssl rand -hex 20)); \
	  cast rpc anvil_setBalance $$DEPLOYER 0x8ac7230489e80000 --rpc-url $(FORK_RPC) > /dev/null && \
	  cast rpc anvil_impersonateAccount $$DEPLOYER --rpc-url $(FORK_RPC) > /dev/null && \
	  echo "Deploying from throwaway address $$DEPLOYER (no private key exists for it)" && \
	  cd contracts && AGENT_ADDRESS=$${AGENT_ADDRESS:-$(ANVIL_1)} forge script script/Deploy.s.sol --rpc-url $(FORK_RPC) --broadcast --slow --unlocked --sender $$DEPLOYER

deploy-aevum: ## Deploy Ahead to Aevum testnet. Needs ACCOUNT=<keystore name> and AGENT_ADDRESS
	@test -n "$(ACCOUNT)" || (echo "Set ACCOUNT=<name>. Create one with: cast wallet import <name> --interactive" && exit 1)
	@test -n "$(AGENT_ADDRESS)" || (echo "Set AGENT_ADDRESS=<the agent's address>." && exit 1)
	cd contracts && forge script script/Deploy.s.sol --rpc-url $(AEVUM_RPC) --broadcast --legacy --account $(ACCOUNT)

POOL_ADDRESS ?= 0xb3FadD8979dAa3BbE434cedB8aaCE8A104D668EA
deploy-account: ## Pool owner -> ERC-4337 smart account with a watchdog session. ACCOUNT=<owner keystore> WATCHDOG=<address>
	@test -n "$(ACCOUNT)" || (echo "Set ACCOUNT=<keystore name> (the pool's current owner)." && exit 1)
	@test -n "$(WATCHDOG)" || (echo "Set WATCHDOG=<the watchdog session key's address>." && exit 1)
	cd contracts && POOL_ADDRESS=$(POOL_ADDRESS) WATCHDOG=$(WATCHDOG) forge script script/DeployAccount.s.sol --rpc-url $(AEVUM_RPC) --broadcast --legacy --account $(ACCOUNT)

mint: ## `make anvil` only: mint AMOUNT MockUSD8 to TO. Needs CHECKOUT=<AheadCheckout address>
	@test -n "$(TO)" -a -n "$(CHECKOUT)" || (echo "Usage: make mint TO=0x... CHECKOUT=0x... [AMOUNT=100]" && exit 1)
	cast send $$(cast call $(CHECKOUT) "token()(address)" --rpc-url $(LOCAL_RPC)) "mint(address,uint256)" $(TO) $$(cast parse-units $(AMOUNT) 6) \
	  --rpc-url $(LOCAL_RPC) --unlocked --from $(ANVIL_0) > /dev/null
	@echo "Minted $(AMOUNT) to $(TO)."

deal: ## `make fork` only: give TO AMOUNT tUSD8 and 10 tQDAY for gas
	@test -n "$(TO)" || (echo "Usage: make deal TO=0x... [AMOUNT=100]" && exit 1)
	@test "$$(cast chain-id --rpc-url $(FORK_RPC))" = "$(FORK_CHAIN)" || (echo "This only works on 'make fork'." && exit 1)
	@cast rpc anvil_setBalance $(TO) 0x8ac7230489e80000 --rpc-url $(FORK_RPC) > /dev/null
	@cast rpc anvil_impersonateAccount $(TUSD8_MM) --rpc-url $(FORK_RPC) > /dev/null
	@cast rpc anvil_setBalance $(TUSD8_MM) 0x56BC75E2D63100000 --rpc-url $(FORK_RPC) > /dev/null
	@cast send $(TUSD8) "configureMinter(address,uint256)" $(TUSD8_MM) 1000000000000000 --from $(TUSD8_MM) --unlocked --rpc-url $(FORK_RPC) > /dev/null
	@cast send $(TUSD8) "mint(address,uint256)" $(TO) $$(cast parse-units $(AMOUNT) 6) --from $(TUSD8_MM) --unlocked --rpc-url $(FORK_RPC) > /dev/null
	@echo "tUSD8 balance of $(TO): $$(cast call $(TUSD8) 'balanceOf(address)(uint256)' $(TO) --rpc-url $(FORK_RPC))"

# Slither exits non-zero whenever it reports anything, so the findings are listed and triaged in the README.
slither: ## Static analysis of the Ahead contracts (libraries, tests, scripts and mocks excluded)
	cd contracts && slither . --filter-paths "lib/|test/|script/|mocks/" --exclude-dependencies || true

dev: ## Start the web app on http://localhost:3000
	pnpm dev
