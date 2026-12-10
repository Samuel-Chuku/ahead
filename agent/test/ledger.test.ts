import { describe, expect, it } from "vitest";
import { keccak256, numberToHex } from "viem";
import { Ledger } from "../src/api/ledger";
import { createApp } from "../src/server";
import { DAY } from "../src/underwriter/features";
import { DEP, FakeChain, addr } from "./helpers/fakeChain";
import { rig } from "./helpers/setup";
import { M, P, at } from "./helpers/underwriter";

const OTHER = addr(0x999);
const SPH = 3600;

/** Safe head at day 40, 12:00 UTC (head is 2 blocks later, CONFIRMATIONS = 2), M registered at deploy. */
function chain(): FakeChain {
  const c = new FakeChain(at(40) + 2n);
  c.secondsPerBlock = SPH;
  c.registered(DEP.deployBlock, M);
  c.registered(DEP.deployBlock, OTHER);
  return c;
}

async function served(c: FakeChain, o: { sync?: boolean; readsPerMinutePerIp?: number } = {}) {
  const r = rig({ chain: c });
  if (o.sync !== false) await r.indexer.syncTo();
  const app = createApp({
    indexer: r.indexer,
    ledger: new Ledger(r.store, async (b) => c.time(b)),
    ipHeader: "x-test-ip",
    limits: { readsPerMinutePerIp: o.readsPerMinutePerIp },
  });
  const get = async <T = Record<string, unknown>>(path: string) => {
    const res = await app.request(path, { headers: { "x-test-ip": "1.2.3.4" } });
    return { status: res.status, body: (await res.json()) as T };
  };
  return { ...r, app, get };
}

type Page = { asOfBlock: number; sales: { txHash: string; blockNumber: number; logIndex: number; amount: string; holdback: string }[]; next: string | null };

describe("GET /merchants/:address/sales", () => {
  it("pages newest first through every sale exactly once, stops at asOfBlock, and caps limit at 100", async () => {
    const c = chain();
    for (let d = 30; d < 37; d++) c.paid(at(d), M, P[d % 6]!, BigInt(20_000 + d));
    c.paid(at(37), M, P[0]!, 30_000n); // two sales in one block: the cursor must split them correctly
    c.paid(at(37), M, P[1]!, 31_000n);
    c.paid(at(35), OTHER, P[2]!, 99_000n); // another merchant's sale never appears
    const s = await served(c);

    const first = await s.get<Page>(`/merchants/${M}/sales?limit=3`);
    expect(first.status).toBe(200);
    expect(first.body.asOfBlock).toBe(Number(at(40)));
    expect(first.body.sales.map((x) => x.amount)).toEqual(["31000", "30000", "20036"]);
    const seen = [...first.body.sales];
    let next = first.body.next;
    while (next) {
      const page = await s.get<Page>(`/merchants/${M}/sales?limit=3&before=${next}`);
      seen.push(...page.body.sales);
      next = page.body.next;
    }
    expect(seen).toHaveLength(9);
    expect(new Set(seen.map((x) => `${x.txHash}:${x.logIndex}`)).size).toBe(9);
    const keys = seen.map((x) => x.blockNumber * 1000 + x.logIndex);
    expect(keys).toEqual([...keys].sort((a, b) => b - a));

    // A row past the as-of block (left behind when the indexer rewinds on restart) is not served.
    await s.store.batch([{
      sql: `INSERT INTO sales (merchant, order_id, payer, amount, holdback, block_number, block_time, tx_hash, log_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [M.toLowerCase(), "0x01", P[0]!.toLowerCase(), "77000", "0", Number(at(40)) + 5, c.time(at(40) + 5n), "0xfeed", 0],
    }]);
    expect((await s.get<Page>(`/merchants/${M}/sales?limit=100`)).body.sales.map((x) => x.amount)).not.toContain("77000");

    expect((await s.get(`/merchants/${M}/sales?limit=100`)).status).toBe(200);
    expect(await s.get(`/merchants/${M}/sales?limit=101`)).toMatchObject({ status: 400, body: { error: "invalid_limit" } });
    expect(await s.get(`/merchants/${M}/sales?before=yesterday`)).toMatchObject({ status: 400, body: { error: "invalid_cursor" } });
    expect(await s.get(`/merchants/nope/sales`)).toMatchObject({ status: 400, body: { error: "invalid_address" } });
  });
});

type AdvanceBody = {
  asOfBlock: number;
  advance: null | {
    advanceId: string; owed: string; repaid: string; remaining: string; status: string; holdbackBps: number; termEnd: number;
    accepted: { txHash: string }; closed: { txHash: string } | null;
    repayments: { amount: string; remaining: string; orderId: string | null; txHash: string }[];
  };
};

describe("GET /merchants/:address/advance", () => {
  const hash = (n: number) => keccak256(numberToHex(n, { size: 32 }));
  const accept = (c: FakeChain, block: bigint, advanceId: bigint, merchant = M) =>
    c.poolEvent(block, "OfferAccepted", {
      advanceId, merchant, principal: 1_000_000n, fee: 60_000n, holdbackBps: 1000, termEnd: BigInt(c.time(block) + 60 * DAY), offerHash: hash(Number(advanceId)),
    });

  it("returns the latest advance with each repayment tied to its sale, and the status the events give", async () => {
    // No advance yet.
    expect((await (await served(chain())).get<AdvanceBody>(`/merchants/${M}/advance`)).body).toEqual({ asOfBlock: Number(at(40)), advance: null });

    const c = chain();
    const acc = accept(c, at(31), 1n);
    const s1 = c.repayingSale(at(32), M, P[0]!, 80_000n, 8_000n, 1n, 1_052_000n);
    c.paid(at(32, 15), M, P[1]!, 50_000n); // a plain sale is not a repayment
    const s2 = c.repayingSale(at(33), M, P[2]!, 50_000n, 5_000n, 1n, 1_047_000n);
    accept(c, at(31), 2n, OTHER);
    c.repayingSale(at(34), OTHER, P[3]!, 90_000n, 9_000n, 2n, 1_051_000n); // another merchant's advance
    const a = (await (await served(c)).get<AdvanceBody>(`/merchants/${M}/advance`)).body.advance!;
    expect(a).toMatchObject({ advanceId: "1", owed: "1060000", repaid: "13000", remaining: "1047000", status: "active", holdbackBps: 1000, closed: null });
    expect(a.termEnd).toBe(c.time(at(31)) + 60 * DAY);
    expect(a.accepted.txHash).toBe(acc.transactionHash.toLowerCase());
    expect(a.repayments).toEqual([
      expect.objectContaining({ amount: "8000", remaining: "1052000", orderId: s1.orderId.toLowerCase(), txHash: s1.txHash.toLowerCase() }),
      expect.objectContaining({ amount: "5000", remaining: "1047000", orderId: s2.orderId.toLowerCase(), txHash: s2.txHash.toLowerCase() }),
    ]);

    // Delinquent, then closed by a final repayment: repaid. Written off wins over closed, as on chain.
    const statusOf = async (events: (c: FakeChain) => void) => {
      const x = chain();
      accept(x, at(31), 1n);
      events(x);
      return (await (await served(x)).get<AdvanceBody>(`/merchants/${M}/advance`)).body.advance!.status;
    };
    expect(await statusOf((x) => x.poolEvent(at(35), "Delinquent", { advanceId: 1n, merchant: M }))).toBe("delinquent");
    expect(await statusOf((x) => {
      x.poolEvent(at(35), "Delinquent", { advanceId: 1n, merchant: M });
      x.repayingSale(at(36), M, P[0]!, 10_600_000n, 1_060_000n, 1n, 0n);
      x.poolEvent(at(36), "AdvanceClosed", { advanceId: 1n, merchant: M });
    })).toBe("repaid");
    expect(await statusOf((x) => {
      x.poolEvent(at(35), "WrittenOff", { advanceId: 1n, merchant: M, principalLost: 1_000_000n });
      x.poolEvent(at(36), "AdvanceClosed", { advanceId: 1n, merchant: M });
    })).toBe("written_off");

    // A newer accepted advance replaces the old one.
    const n = chain();
    accept(n, at(31), 1n);
    n.poolEvent(at(32), "AdvanceClosed", { advanceId: 1n, merchant: M });
    accept(n, at(33), 4n);
    expect((await (await served(n)).get<AdvanceBody>(`/merchants/${M}/advance`)).body.advance).toMatchObject({ advanceId: "4", repaid: "0", status: "active", repayments: [] });
  });
});

type DaysBody = { asOfBlock: number; asOfTime: number; days: { date: string; sales: number; volume: string }[] };

describe("GET /merchants/:address/days", () => {
  it("one row per UTC day ending on the as-of day, counting only sales of at least 0.01 tUSD8", async () => {
    const c = chain();
    c.paid(at(38, 3), M, P[0]!, 10_000n); // exactly 0.01: counts
    c.paid(at(38, 20), M, P[1]!, 250_000n);
    c.paid(at(38, 21), M, P[2]!, 9_999n); // dust: doesn't
    c.paid(at(40, 1), M, P[3]!, 50_000n);
    c.paid(at(39, 9), OTHER, P[4]!, 50_000n); // another merchant
    const s = await served(c);

    const r = await s.get<DaysBody>(`/merchants/${M}/days?days=5`);
    expect(r.status).toBe(200);
    expect(r.body.asOfBlock).toBe(Number(at(40)));
    expect(r.body.asOfTime).toBe(c.time(at(40)));
    const day = (d: number) => new Date(c.time(at(d)) * 1000).toISOString().slice(0, 10);
    expect(r.body.days).toEqual([
      { date: day(36), sales: 0, volume: "0" },
      { date: day(37), sales: 0, volume: "0" },
      { date: day(38), sales: 2, volume: "260000" }, // the dust sale's 9,999 is not in the total either
      { date: day(39), sales: 0, volume: "0" },
      { date: day(40), sales: 1, volume: "50000" },
    ]);

    expect((await s.get<DaysBody>(`/merchants/${M}/days`)).body.days).toHaveLength(35);
    expect((await s.get(`/merchants/${M}/days?days=90`)).status).toBe(200);
    expect(await s.get(`/merchants/${M}/days?days=91`)).toMatchObject({ status: 400, body: { error: "invalid_days" } });
    expect(await s.get(`/merchants/${M}/days?days=0`)).toMatchObject({ status: 400, body: { error: "invalid_days" } });
  });
});

describe("Ledger routes", () => {
  it("answer 503 until the indexer has loaded its cursors, and 429 past the per-IP read limit", async () => {
    const cold = await served(chain(), { sync: false });
    expect(await cold.get(`/merchants/${M}/sales`)).toMatchObject({ status: 503, body: { error: "index_starting" } });

    const s = await served(chain(), { readsPerMinutePerIp: 2 });
    expect((await s.get(`/merchants/${M}/sales`)).status).toBe(200);
    expect((await s.get(`/merchants/${M}/advance`)).status).toBe(200);
    expect(await s.get(`/merchants/${M}/days`)).toMatchObject({ status: 429, body: { error: "rate_limited" } });
  });
});

type PoolBody = {
  asOfBlock: number;
  totals: Record<string, string>;
  rows: { kind: string; amount: string; account: string; advanceId: string | null; principalPart: string | null; feePart: string | null; txHash: string; sale: { orderId: string; payer: string; amount: string; holdback: string } | null }[];
};

describe("GET /pool", () => {
  const L = addr(0x1e1);
  const accept = (c: FakeChain, block: bigint, advanceId: bigint, merchant: `0x${string}`, principal: bigint, fee: bigint) =>
    c.poolEvent(block, "OfferAccepted", {
      advanceId, merchant, principal, fee, holdbackBps: 1000, termEnd: BigInt(c.time(block) + 60 * DAY), offerHash: keccak256(numberToHex(Number(advanceId), { size: 32 })),
    });

  it("lists the pool's ledger newest first and splits each repayment into principal and fee as the pool does", async () => {
    const c = chain();
    c.poolEvent(at(30), "Deposit", { lender: L, assets: 2_000_000n, shares: 2_000_000n });
    accept(c, at(31), 1n, M, 1_000_000n, 60_000n);
    // Pro rata, rounded down: 8,000 × 1,000,000 / 1,060,000 = 7,547 principal, 453 fee.
    const s1 = c.repayingSale(at(32), M, P[0]!, 80_000n, 8_000n, 1n, 1_052_000n);
    // 50,000 × 1,000,000 / 1,060,000 = 47,169 principal, 2,831 fee.
    c.repayingSale(at(33), M, P[1]!, 500_000n, 50_000n, 1n, 1_002_000n);
    // The closing payment returns the rest of the principal: 1,000,000 − 7,547 − 47,169 = 945,284; fee 56,716.
    c.repayingSale(at(34), M, P[2]!, 10_020_000n, 1_002_000n, 1n, 0n);
    c.poolEvent(at(35), "Withdraw", { lender: L, shares: 500_000n, assets: 503_000n });
    const s = await served(c);

    const r = await s.get<PoolBody>(`/pool`);
    expect(r.status).toBe(200);
    expect(r.body.asOfBlock).toBe(Number(at(40)));
    expect(r.body.totals).toEqual({
      deposited: "2000000", withdrawn: "503000", advanced: "1000000",
      repaid: "1060000", principalRepaid: "1000000", feeIncome: "60000", // a closed advance returns exactly principal + fee
    });
    expect(r.body.rows.map((x) => [x.kind, x.amount, x.principalPart, x.feePart])).toEqual([
      ["withdraw", "503000", null, null],
      ["repaid", "1002000", "945284", "56716"],
      ["repaid", "50000", "47169", "2831"],
      ["repaid", "8000", "7547", "453"],
      ["advance", "1000000", null, null],
      ["deposit", "2000000", null, null],
    ]);
    expect(r.body.rows[1]).toMatchObject({ account: M.toLowerCase(), advanceId: "1" });
    // Each repayment carries the sale that made it: what the buyer paid and the part that came to the pool.
    expect(r.body.rows[3]!.sale).toEqual({ orderId: s1.orderId.toLowerCase(), payer: P[0]!.toLowerCase(), amount: "80000", holdback: "8000" });
    expect(r.body.rows[1]!.sale).toMatchObject({ amount: "10020000", holdback: "1002000" });
    expect(r.body.rows[0]!.sale).toBeNull();
    expect(r.body.rows[5]).toMatchObject({ account: L.toLowerCase() });

    // limit trims the rows, never the totals; it is capped at 100.
    const two = await s.get<PoolBody>(`/pool?limit=2`);
    expect(two.body.rows.map((x) => x.kind)).toEqual(["withdraw", "repaid"]);
    expect(two.body.totals.feeIncome).toBe("60000");
    expect(await s.get(`/pool?limit=101`)).toMatchObject({ status: 400, body: { error: "invalid_limit" } });
  });

  it("each sale carries the repayment it made, and a buyer's purchases list every shop it paid", async () => {
    const c = chain();
    accept(c, at(31), 1n, M, 1_000_000n, 60_000n);
    c.paid(at(31), OTHER, P[0]!, 40_000n); // a shop with no advance: nothing repaid
    const s1 = c.repayingSale(at(32), M, P[0]!, 80_000n, 8_000n, 1n, 1_052_000n);
    c.paid(at(33), M, P[1]!, 70_000n); // another buyer
    const s = await served(c);

    type Rep = { advanceId: string; amount: string; principalPart: string; feePart: string } | null;
    const sales = await s.get<{ sales: { orderId: string; repayment: Rep }[] }>(`/merchants/${M}/sales`);
    expect(sales.body.sales.map((x) => x.repayment)).toEqual([
      null,
      { advanceId: "1", amount: "8000", principalPart: "7547", feePart: "453" },
    ]);

    const mine = await s.get<{ asOfBlock: number; purchases: { merchant: string; amount: string; orderId: string; repayment: Rep }[]; next: string | null }>(
      `/payers/${P[0]}/purchases`,
    );
    expect(mine.status).toBe(200);
    expect(mine.body.purchases.map((x) => [x.merchant, x.amount, x.repayment?.amount ?? null])).toEqual([
      [M.toLowerCase(), "80000", "8000"],
      [OTHER.toLowerCase(), "40000", null],
    ]);
    expect(mine.body.purchases[0]!.orderId).toBe(s1.orderId.toLowerCase());
    expect(mine.body.next).toBeNull();
    const paged = await s.get<{ purchases: unknown[]; next: string | null }>(`/payers/${P[0]}/purchases?limit=1`);
    expect(paged.body.purchases).toHaveLength(1);
    expect(paged.body.next).not.toBeNull();
    expect(await s.get(`/payers/not-an-address/purchases`)).toMatchObject({ status: 400, body: { error: "invalid_address" } });
    expect((await s.get<{ purchases: unknown[] }>(`/payers/${addr(0x4242)}/purchases`)).body.purchases).toEqual([]);
  });

  it("lists the owner's actions newest first, marking the ones the watchdog sent", async () => {
    const c = chain();
    const agent = addr(0xa9e);
    c.poolEvent(at(30), "AgentSet", { agent, expiry: 123n });
    const revoke = c.poolEvent(at(31), "AgentRevoked", { agent });
    c.poolEvent(at(32), "Paused", { account: addr(0xacc) });
    const s = await served(c);
    await s.store.batch([{
      sql: `INSERT INTO watchdog_actions (key, created_at, kind, rule, reason, tx_hash, status) VALUES ('drill:1', 1, 'drill', 'drill', 'x', ?, 'sent')`,
      params: [revoke.transactionHash],
    }]);
    const r = await s.get<{ controls: { event: string; by: string | null; args: Record<string, string> }[] }>(`/controls`);
    expect(r.status).toBe(200);
    expect(r.body.controls.map((x) => [x.event, x.by])).toEqual([
      ["Paused", null],
      ["AgentRevoked", "watchdog"],
      ["AgentSet", null],
    ]);
    expect(r.body.controls[2]!.args.agent?.toLowerCase()).toBe(agent.toLowerCase());
  });

  it("a prepayment has no sale; a plain sale in another transaction is never tied to it", async () => {
    const c = chain();
    accept(c, at(31), 1n, M, 1_000_000n, 60_000n);
    c.paid(at(32), M, P[0]!, 70_000n); // no advance share in it
    c.poolEvent(at(33), "Repaid", { advanceId: 1n, amount: 100_000n, remaining: 960_000n });
    const r = await (await served(c)).get<PoolBody>(`/pool`);
    expect(r.body.rows[0]).toMatchObject({ kind: "repaid", amount: "100000", sale: null });
  });

  it("is empty for a fresh pool and answers 503 while the index starts", async () => {
    const r = await (await served(chain())).get<PoolBody>(`/pool`);
    expect(r.body).toEqual({
      asOfBlock: Number(at(40)),
      totals: { deposited: "0", withdrawn: "0", advanced: "0", repaid: "0", principalRepaid: "0", feeIncome: "0" },
      rows: [],
    });
    expect(await (await served(chain(), { sync: false })).get(`/pool`)).toMatchObject({ status: 503, body: { error: "index_starting" } });
  });
});
