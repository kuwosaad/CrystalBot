import { expect, it } from "vitest";
import { canAnswer, liveManualAsk } from "./live-asks";

const ask = (createdAt: number) => ({ createdAt, key: "choice", state: "open" as const });

it("expires a saved question when the turn ends and keeps it expired on restart", () => {
  expect(liveManualAsk("active", "active", 10, ask(15))).toBe(true);
  expect(liveManualAsk("idle", "idle", 20, ask(15))).toBe(false);
  expect(liveManualAsk("active", "active", 30, ask(15))).toBe(false);
  expect(liveManualAsk("active", "active", 30, ask(30))).toBe(true);
});

it("rejects stale requests while stopping", () => {
  expect(canAnswer("stopping", "active")).toBe(false);
  expect(canAnswer("active", "stopping")).toBe(false);
});

it("allows a suspended native interaction, but an offline host is not waiting for input", () => {
  expect(canAnswer("idle", "idle")).toBe(true);
  expect(canAnswer("active", "waiting-for-host")).toBe(false);
});

it.each(["slip-blocked", "helper-batch-unconfirmed", "rate-limit-chief", "incident-held", "incident-delivery"])(
  "keeps %s notices actionable without starting a turn", (prefix) => {
    const notice = { ...ask(10), key: prefix + ":example" };
    expect(liveManualAsk("idle", "idle", 20, notice)).toBe(true);
    expect(liveManualAsk("error", "error", 30, notice)).toBe(true);
    expect(liveManualAsk("active", "active", 40, notice)).toBe(true);
  },
);
