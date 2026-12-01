import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { encodeAbiParameters, keccak256 } from "viem";
import { authorizationNonce, CATALOG, priceOf } from "./shop.ts";

describe("shop prices", () => {
  it("every item is 0.02 to 0.08 tUSD8, at or above the 0.01 dust line", () => {
    for (const i of CATALOG) assert.ok(i.price >= 20_000n && i.price <= 80_000n, i.id);
  });

  it("a basket costs exactly the sum of its items", () => {
    assert.equal(priceOf(["loaf"]), 60_000n);
    assert.equal(priceOf(["loaf", "basil"]), 80_000n);
    assert.equal(priceOf(["loaf", "eggs", "honey", "basil"]), 210_000n);
  });

  it("anything else has no price, so the relayer refuses it", () => {
    for (const bad of [[], ["loaf", "loaf"], ["caviar"], ["loaf", "eggs", "honey", "basil", "loaf"], "loaf", null, [1], undefined]) {
      assert.equal(priceOf(bad), null, JSON.stringify(bad));
    }
  });
});

describe("authorization nonce", () => {
  it("matches the checkout's keccak256(abi.encode(checkout, merchant, orderId, amount))", () => {
    const checkout = "0x653a93f2018DfcCf6bE8b70d7cA227b27ADE6037";
    const merchant = "0x93abb2B23159f3180257BEa2e35a46BAE18574d7";
    const orderId = `0x${"11".repeat(32)}` as const;
    const expected = keccak256(
      encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "bytes32" }, { type: "uint256" }], [checkout, merchant, orderId, 80_000n]),
    );
    assert.equal(authorizationNonce(checkout, merchant, orderId, 80_000n), expected);
    // A different amount or shop gives a different nonce: a signature can't be reused for either.
    assert.notEqual(authorizationNonce(checkout, merchant, orderId, 80_001n), expected);
    assert.notEqual(authorizationNonce(checkout, "0x7edDd5C0e261c134E10A900C383d6F6B283F2B7D", orderId, 80_000n), expected);
  });
});
