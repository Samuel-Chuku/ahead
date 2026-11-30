import { describe, expect, it } from "vitest";
import { fundingEdges, salesFor } from "../src/indexer/queries";
import { FakeChain, addr } from "./helpers/fakeChain";
import { rig } from "./helpers/setup";

const M = addr(0x111);

/** An indexed chain with `n` sales by `n` distinct payers, each funded by the merchant. */
async function withSales(n: number) {
  const chain = new FakeChain(1000n + BigInt(n) + 10n);
  chain.registered(1000n, M);
  for (let i = 0; i < n; i++) {
    const payer = addr(0x10000 + i);
    chain.transfer(1001n + BigInt(i), M, payer, 5n);
    chain.paid(1001n + BigInt(i), M, payer, 1n);
  }
  const r = rig({ chain });
  await r.indexer.syncTo();
  return r;
}

async function statementsFor(r: Awaited<ReturnType<typeof withSales>>, fn: () => Promise<unknown[]>) {
  const before = r.store.statementCount;
  const rows = await fn();
  return { statements: r.store.statementCount - before, rows: rows.length };
}

describe("No N+1 (queries)", () => {
  it("salesFor and fundingEdges each run a constant number of statements for 10 and for 1,000 sales", async () => {
    const small = await withSales(10);
    const large = await withSales(1000);
    const s10 = await statementsFor(small, () => salesFor(small.store, M, 0, 2 ** 31));
    const s1000 = await statementsFor(large, () => salesFor(large.store, M, 0, 2 ** 31));
    const f10 = await statementsFor(small, () => fundingEdges(small.store, M, 0));
    const f1000 = await statementsFor(large, () => fundingEdges(large.store, M, 0));
    expect([s10.rows, s1000.rows, f10.rows, f1000.rows]).toEqual([10, 1000, 10, 1000]);
    expect(s10.statements).toBe(1);
    expect(s1000.statements).toBe(1);
    expect(f10.statements).toBe(1);
    expect(f1000.statements).toBe(1);
  });
});
