import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { priceOf } from "./shop.ts";
import { shopRefusal } from "./relayRules.ts";

// Rule tests for which shops the relayer pays gas for.
const SHOP = "0x93abb2B23159f3180257BEa2e35a46BAE18574d7";
const BUYER = "0x8517b09E3b56d98D359ac6132daB8163E16a224C";

describe("which shops the relayer pays gas for", () => {
  it("pays for any shop registered on the checkout", () => {
    assert.equal(shopRefusal(SHOP, BUYER, true), null);
  });
  it("refuses a shop that isn't registered", () => {
    assert.equal(shopRefusal(SHOP, BUYER, false)?.status, 400);
  });
  it("refuses, sending nothing, when registration can't be read", () => {
    assert.equal(shopRefusal(SHOP, BUYER, null)?.status, 503);
  });
  it("refuses a shop buying from itself, in any letter case", () => {
    assert.equal(shopRefusal(SHOP, SHOP.toLowerCase() as `0x${string}`, true)?.status, 400);
  });
  it("still only prices baskets from the catalogue", () => {
    assert.equal(priceOf(["loaf", "honey"]), 140_000n);
    assert.equal(priceOf(["caviar"]), null);
    assert.equal(priceOf([]), null);
  });
});
