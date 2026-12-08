import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { Ledger } from "../src/api/ledger";
import { shopProfileTypedData, SHOPS_MAX } from "../src/api/shops";
import { Shops } from "../src/api/shops";
import { createApp } from "../src/server";
import { DEP, FakeChain } from "./helpers/fakeChain";
import { rig } from "./helpers/setup";
import { at, P } from "./helpers/underwriter";

// Rule tests for opening a shop and naming it: each fails when its rule is broken.

const CHAIN_ID = 44005;
const shop = privateKeyToAccount("0x1111111111111111111111111111111111111111111111111111111111111111");
const other = privateKeyToAccount("0x2222222222222222222222222222222222222222222222222222222222222222");
const stranger = privateKeyToAccount("0x3333333333333333333333333333333333333333333333333333333333333333");
const NOW = 1_800_000_000;

async function served(o: { profilesPerShopPerHour?: number; extraShops?: number } = {}) {
  const c = new FakeChain(at(40) + 2n);
  c.secondsPerBlock = 3600;
  c.registered(DEP.deployBlock, shop.address);
  c.registered(DEP.deployBlock + 1n, other.address);
  c.paid(at(39), shop.address, P[0]!, 50_000n);
  c.paid(at(39), shop.address, P[1]!, 30_000n);
  const r = rig({ chain: c });
  await r.indexer.syncTo();
  for (let i = 0; i < (o.extraShops ?? 0); i++) {
    await r.store.batch([{ sql: `INSERT INTO merchant_addresses (merchant, address, from_block) VALUES (?, ?, ?)`, params: [`0xe${String(i).padStart(39, "0")}`, `0xe${String(i).padStart(39, "0")}`, 10 + i] }]);
  }
  const blockTime = async (b: bigint) => c.time(b);
  const app = createApp({
    indexer: r.indexer,
    ledger: new Ledger(r.store, blockTime),
    shops: new Shops(r.store, CHAIN_ID, blockTime, () => NOW),
    ipHeader: "x-test-ip",
    limits: { profilesPerShopPerHour: o.profilesPerShopPerHour },
  });
  const post = async (path: string, body: unknown) => {
    const res = await app.request(path, { method: "POST", headers: { "content-type": "application/json", "x-test-ip": "1.2.3.4" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const get = async (path: string) => {
    const res = await app.request(path, { headers: { "x-test-ip": "1.2.3.4" } });
    return { status: res.status, body: (await res.json()) as { merchants: { address: string; name: string | null; category: string | null; sales30: number; volume30: string }[] } };
  };
  return { ...r, app, post, get };
}

type Signer = typeof shop;
async function signed(by: Signer, p: { merchant?: Address; name?: string; category?: string; issuedAt?: number } = {}) {
  const profile = { merchant: p.merchant ?? shop.address, name: p.name ?? "Ada's Kitchen", category: p.category ?? "Food & drink", issuedAt: p.issuedAt ?? NOW };
  const signature = await by.signTypedData(shopProfileTypedData(CHAIN_ID, { ...profile, issuedAt: BigInt(profile.issuedAt) }));
  return { profile, signature };
}

describe("POST /merchants/:address/profile", () => {
  it("saves a name signed by the shop itself, and the directory shows it", async () => {
    const s = await served();
    const res = await s.post(`/merchants/${shop.address}/profile`, await signed(shop));
    expect(res.status).toBe(200);
    expect(res.body.profile).toMatchObject({ name: "Ada's Kitchen", category: "Food & drink" });
    const list = await s.get("/merchants");
    expect(list.body.merchants.find((m) => m.address === shop.address.toLowerCase())).toMatchObject({ name: "Ada's Kitchen", sales30: 2, volume30: "80000" });
  });

  it("rejects a profile signed by anyone but the shop", async () => {
    const s = await served();
    const res = await s.post(`/merchants/${shop.address}/profile`, await signed(stranger));
    expect(res).toMatchObject({ status: 401, body: { error: "wrong_signer" } });
  });

  it("rejects a profile for one shop posted under another shop's address", async () => {
    const s = await served();
    const res = await s.post(`/merchants/${other.address}/profile`, await signed(shop));
    expect(res).toMatchObject({ status: 401, body: { error: "merchant_mismatch" } });
  });

  it("rejects a signature older than 5 minutes, or from the future", async () => {
    const s = await served();
    expect(await s.post(`/merchants/${shop.address}/profile`, await signed(shop, { issuedAt: NOW - 6 * 60 }))).toMatchObject({ status: 401, body: { error: "request_expired" } });
    expect(await s.post(`/merchants/${shop.address}/profile`, await signed(shop, { issuedAt: NOW + 120 }))).toMatchObject({ status: 401, body: { error: "request_in_future" } });
  });

  it("refuses a wallet that isn't registered on the checkout", async () => {
    const s = await served();
    const res = await s.post(`/merchants/${stranger.address}/profile`, await signed(stranger, { merchant: stranger.address }));
    expect(res).toMatchObject({ status: 409, body: { error: "not_registered" } });
  });

  it("refuses names outside the rules and categories outside the list", async () => {
    const s = await served();
    for (const name of ["A", "x".repeat(33), "<b>Shop</b>", "Two  spaces", " Padded "]) {
      expect((await s.post(`/merchants/${shop.address}/profile`, await signed(shop, { name }))).body.error).toBe("invalid_name");
    }
    expect((await s.post(`/merchants/${shop.address}/profile`, await signed(shop, { category: "Weapons" }))).body.error).toBe("invalid_category");
  });

  it("keeps the demo shops' names and every taken name, case-insensitively", async () => {
    const s = await served();
    expect(await s.post(`/merchants/${shop.address}/profile`, await signed(shop, { name: "MAMA'S PROVISIONS" }))).toMatchObject({ status: 409, body: { error: "name_taken" } });
    expect((await s.post(`/merchants/${shop.address}/profile`, await signed(shop))).status).toBe(200);
    const taken = await s.post(`/merchants/${other.address}/profile`, await signed(other, { merchant: other.address, name: "ada's kitchen" }));
    expect(taken).toMatchObject({ status: 409, body: { error: "name_taken" } });
  });

  it("stores the same signed profile once, and never lets an older one overwrite a newer one", async () => {
    const s = await served();
    const newer = await signed(shop, { name: "Ada's Kitchen", issuedAt: NOW });
    const older = await signed(shop, { name: "Old Name", issuedAt: NOW - 60 });
    const a = await s.post(`/merchants/${shop.address}/profile`, newer);
    const b = await s.post(`/merchants/${shop.address}/profile`, newer);
    expect(b.body).toEqual(a.body);
    expect((await s.post(`/merchants/${shop.address}/profile`, older)).body.profile).toMatchObject({ name: "Ada's Kitchen" });
    const rows = await s.store.query<{ n: number }>(`SELECT COUNT(*) AS n FROM shop_profiles`);
    expect(Number(rows[0]!.n)).toBe(1);
  });

  it("limits each shop to 5 name changes an hour", async () => {
    const s = await served({ profilesPerShopPerHour: 5 });
    for (let i = 0; i < 5; i++) {
      expect((await s.post(`/merchants/${shop.address}/profile`, await signed(shop, { name: `Shop ${i}`, issuedAt: NOW - 100 + i }))).status).toBe(200);
    }
    expect(await s.post(`/merchants/${shop.address}/profile`, await signed(shop, { name: "Shop 6", issuedAt: NOW }))).toMatchObject({ status: 429, body: { error: "rate_limited" } });
  });
});

describe("GET /merchants", () => {
  it("lists registered shops newest first, unnamed ones with a null name, at most 200", async () => {
    const s = await served();
    const list = await s.get("/merchants");
    expect(list.status).toBe(200);
    expect(list.body.merchants.map((m) => m.address)).toEqual([other.address.toLowerCase(), shop.address.toLowerCase()]);
    expect(list.body.merchants[0]).toMatchObject({ name: null, category: null, sales30: 0, volume30: "0" });

    const many = await served({ extraShops: SHOPS_MAX + 5 });
    expect((await many.get("/merchants")).body.merchants).toHaveLength(SHOPS_MAX);
  });
});
