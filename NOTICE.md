# Third-party notices

Ahead is MIT licensed (see [LICENSE](LICENSE)). It builds on the open-source projects below.
None of their code is copied into this repository: the Solidity libraries are git submodules that keep
their own LICENSE files, and the JavaScript packages are installed from npm.

## Solidity libraries (`contracts/lib`, git submodules)

| Project | Version | License | Source |
|---|---|---|---|
| forge-std | v1.9.6 | MIT or Apache-2.0 | https://github.com/foundry-rs/forge-std |
| OpenZeppelin Contracts | v5.1.0 | MIT | https://github.com/OpenZeppelin/openzeppelin-contracts |

## JavaScript packages (direct dependencies)

| Package | Version | License | Used in |
|---|---|---|---|
| next | 16.4.5 | MIT | web |
| react, react-dom | 19.2.0 | MIT | web |
| @rainbow-me/rainbowkit | 2.2.11 | MIT | web |
| wagmi | 2.19.5 | MIT | web |
| @tanstack/react-query | 5.90.2 | MIT | web |
| viem | 2.57.12 | MIT | web, agent, examples, packages/aevum |
| @ethereumjs/vm, evm, block, common, tx, util | 10.1.3 | MPL-2.0, MIT (common) | web (the simulator's in-tab chain) |
| hono, @hono/node-server | 4.13.18, 2.1.11 | MIT | agent |
| pino | 10.4.0 | MIT | agent |
| zod | 4.6.7 | MIT | agent |
| tsx | 4.23.15 | MIT | agent, examples (dev) |
| vitest | 5.1.2 | MIT | agent (dev) |
| typescript | 5.9.3 | Apache-2.0 | all (dev) |

The Archivo typeface is under the SIL Open Font License ([license](web/src/app/fonts/Archivo-OFL.txt)).

Their own dependencies carry their own licenses. To list them all, run `pnpm licenses list` in the repo root.

## Ahead

Ahead is built on the [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) (MIT, see [LICENSE](LICENSE)).
