import { vi } from "vitest";
import type { Address, Hex, LocalAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { AgentMonitor } from "../../src/underwriter/agentStatus";
import type { AgentOnChain, Offer, PoolReader } from "../../src/underwriter/chain";
import { DAY } from "../../src/underwriter/features";
import { offerHash } from "../../src/underwriter/offers";
import type { PoolState } from "../../src/underwriter/policy";
import { Underwriter, type RationaleWriter } from "../../src/underwriter/service";
import { BASE_TIME, DEP, FakeChain, addr } from "./fakeChain";
import { rig } from "./setup";
import type { Logger } from "../../src/log";

export const CHAIN_ID = 440050;
export const M = addr(0x111);
export const P = [1, 2, 3, 4, 5, 6].map((i) => addr(0x200 + i));
const SPH = 3600;
const DAY0 = Math.ceil(BASE_TIME / DAY) * DAY + 50 * DAY;
export const at = (d: number, hour = 12) => BigInt(Math.round((DAY0 + d * DAY + hour * 3600 - BASE_TIME) / SPH));
export const usd = (s: string) => BigInt(Math.round(Number(s) * 1e6));

/** A tier-A merchant: 45 sales of 0.11 over 9 days from 6 payers, so 4.95 tUSD8 organic → offer 0.99. */
export function goodChain(merchant: Address = M): FakeChain {
  const c = new FakeChain(at(40) + 2n);
  c.secondsPerBlock = SPH;
  c.registered(DEP.deployBlock, merchant);
  for (let i = 0; i < 45; i++) c.paid(at(30 + (i % 9), 8 + (i % 10)), merchant, P[i % 6]!, 110_000n);
  return c;
}

export class FakePool implements PoolReader {
  state: PoolState = {
    limits: {
      maxPerMerchant: usd("1.5"), maxExposure: usd("2.5"), dailyCap: usd("2"),
      minFeeBps: 300, maxFeeBps: 1200, minHoldbackBps: 500, maxHoldbackBps: 2500, minTermDays: 7, maxTermDays: 90,
    },
    idleCash: usd("2.5"),
    outstandingPrincipal: 0n,
    dailyOriginatedToday: 0n,
    advanceStatus: 0,
  };
  agent: AgentOnChain;
  used = new Set<bigint>();
  hashOverride: Hex | undefined;
  now: number;
  constructor(private readonly chain: FakeChain, agent: Address) {
    this.agent = { agent, expiry: 0, revoked: false };
    this.now = chain.time(chain.head);
    this.agent.expiry = this.now + 10 * DAY;
  }
  chainTime = async () => this.now;
  blockTime = async (b: bigint) => this.chain.time(b);
  poolState = async () => structuredClone(this.state);
  agentOnChain = async () => ({ ...this.agent });
  hashOffer = async (o: Offer) => this.hashOverride ?? offerHash(CHAIN_ID, DEP.pool, o);
  usedNonce = async (n: bigint) => this.used.has(n);
}

export async function setup(o: { account?: LocalAccount | null; chain?: FakeChain; rationale?: RationaleWriter; log?: Logger } = {}) {
  const chain = o.chain ?? goodChain();
  const r = rig({ chain });
  await r.indexer.syncTo();
  const privateKey = generatePrivateKey();
  const key = privateKeyToAccount(privateKey);
  const account = o.account === null ? undefined : (o.account ?? key);
  const signSpy = account ? vi.spyOn(account, "signTypedData") : undefined;
  const pool = new FakePool(chain, (account ?? key).address);
  const monitor = new AgentMonitor(pool, account?.address, () => pool.now, o.log);
  await monitor.refresh();
  const rationale = vi.fn<RationaleWriter>(o.rationale ?? (async () => ({ text: "ok", source: "template" as const })));
  const uw = new Underwriter({ store: r.store, indexer: r.indexer, reader: pool, monitor, account, chainId: CHAIN_ID, pool: DEP.pool, rationale, now: () => pool.now, log: o.log });
  const rows = async () => {
    const [x] = await r.store.query<{ o: number; d: number }>("SELECT (SELECT count(*) FROM offers) AS o, (SELECT count(*) FROM decisions) AS d");
    return x!;
  };
  /** privateKey is the agent key setup generated (unset when the caller passed its own account). */
  return { ...r, chain, pool, monitor, uw, account, signSpy, rationale, rows, privateKey: o.account === undefined ? privateKey : undefined };
}

