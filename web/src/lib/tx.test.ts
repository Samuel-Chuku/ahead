import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { txRef } from "./tx.ts";

const HASH = "0x9F3A000000000000000000000000000000000000000000000000000000D04E";

describe("txRef", () => {
  it("links to the explorer only on Aevum testnet (44005)", () => {
    assert.deepEqual(txRef(44005, HASH), {
      short: "0x9f3a…d04e",
      full: HASH.toLowerCase(),
      url: `https://explorer-test.qday.info/tx/${HASH.toLowerCase()}`,
    });
  });

  it("on the fork and on local anvil there is no link, only the short and exact hash", () => {
    for (const chainId of [440050, 31337]) {
      assert.deepEqual(txRef(chainId, HASH), { short: "0x9f3a…d04e", full: HASH.toLowerCase(), url: null });
    }
  });
});
