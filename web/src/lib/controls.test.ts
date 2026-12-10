import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { agentStanding, controlActions, controlEvents, duration, EXPIRING_WITHIN_S, timeLeft } from "./controls.ts";

describe("the agent's standing", () => {
  const now = 1_800_000_000;
  it("is revoked whenever the owner revoked it, even if the permission also ran out", () => {
    assert.equal(agentStanding(true, now + 86_400 * 10, now), "revoked");
    assert.equal(agentStanding(true, now - 1, now), "revoked");
  });
  it("is expired from the second the permission ends", () => {
    assert.equal(agentStanding(false, now, now), "expired");
    assert.equal(agentStanding(false, now - 60, now), "expired");
  });
  it("warns in the last 48 hours, and is active before that", () => {
    assert.equal(agentStanding(false, now + EXPIRING_WITHIN_S, now), "expiring");
    assert.equal(agentStanding(false, now + EXPIRING_WITHIN_S + 1, now), "active");
  });
});

describe("time left and durations", () => {
  it("counts down to the hour, then the minute", () => {
    assert.equal(timeLeft(13 * 86_400 + 17 * 3600 + 59 * 60), "13 d 17 h");
    assert.equal(timeLeft(5 * 3600 + 12 * 60), "5 h 12 m");
    assert.equal(timeLeft(48 * 60 + 30), "48 m");
    assert.equal(timeLeft(-5), "0 m");
  });
  it("names the contract's periods in days or hours", () => {
    assert.equal(duration(1_209_600), "14 days");
    assert.equal(duration(86_400), "1 day");
    assert.equal(duration(3600), "1 hour");
  });
});

describe("the owner's control actions, from the explorer", () => {
  const items = [
    { method: "unpause", hash: "0x037d", timestamp: "2026-12-08T07:53:12.000000Z", status: "ok" },
    { method: "pause", hash: "0xdf75", timestamp: "2026-12-08T07:52:37.000000Z", status: "ok" },
    { method: "acceptOffer", hash: "0x975e", timestamp: "2026-12-08T07:21:34.000000Z", status: "ok" },
    { method: "revokeAgent", hash: "0xde9a", timestamp: "2026-12-08T07:39:16.000000Z", status: "error" },
    { method: null, hash: "0xa7d5", timestamp: "2026-11-30T17:09:58.000000Z", status: "ok" },
    { method: "setAgent", hash: "0x528b", timestamp: "not a date", status: "ok" },
  ];
  it("keeps only successful owner controls, newest first as the explorer gives them", () => {
    const got = controlActions(items);
    assert.deepEqual(
      got.map((a) => [a.method, a.label]),
      [
        ["unpause", "Pool unpaused"],
        ["pause", "Pool paused"],
      ],
    );
    assert.equal(got[0].at, Date.UTC(2026, 11, 8, 7, 53, 12) / 1000);
  });
  it("returns nothing for anything that isn't a list", () => {
    assert.deepEqual(controlActions(null), []);
    assert.deepEqual(controlActions({ items: [] }), []);
  });
});

test("control events: the pool's own events become actions, the deploy-time owner is skipped, the watchdog is named", () => {
  const z = "0x0000000000000000000000000000000000000000";
  const rows: { event: string; txHash: string; blockTime: number; args: Record<string, string>; by: "watchdog" | null }[] = [
    { event: "AgentRevoked", txHash: "0xa", blockTime: 30, args: { agent: "0x1" }, by: "watchdog" },
    { event: "OwnershipTransferred", txHash: "0xb", blockTime: 20, args: { previousOwner: "0x4b11", newOwner: "0xacc" }, by: null },
    { event: "Deposit", txHash: "0xc", blockTime: 15, args: {}, by: null },
    { event: "OwnershipTransferred", txHash: "0xd", blockTime: 10, args: { previousOwner: z, newOwner: "0x4b11" }, by: null },
  ];
  assert.deepEqual(
    controlEvents(rows).map((a) => [a.label, a.by]),
    [
      ["Agent revoked", "watchdog"],
      ["Owner changed", null],
    ],
  );
});
