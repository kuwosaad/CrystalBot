// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActivityAvatar } from "./activity-avatar";

const list = vi.hoisted(() => vi.fn());
vi.mock("@get-bb/plugin-sdk/app", () => {
  const sdk = { threads: { events: { list } } };
  return { useSdk: () => sdk };
});
vi.mock("../appearance/motion", () => ({ useMotionLevel: () => "off" }));

afterEach(() => { cleanup(); list.mockReset(); });

it.each([
  ["completed", 101, "happy"],
  ["failed", 101, "error"],
  ["completed", 90, "sleepy"],
] as const)("checks %s at %i only after work on the same chat", async (status, createdAt, expected) => {
  const start = Date.now() - 100;
  list.mockResolvedValue([{ type: "turn/completed", createdAt: start + createdAt, data: { status } }]);
  const face = (active: boolean) => <ActivityAvatar name="Builder" eyes="sleepy"
    thread={{ id: "thread", runtimeStatus: active ? "active" : "idle", queuedWork: "none",
      experimental_statusChangedAt: start + (active ? 100 : 102), hasPendingInteraction: false }}
    dot={{ tone: active ? "running" : "idle", color: "gray", label: active ? "Working" : "Ready" }} />;
  const view = render(face(false));
  const expression = () => view.container.firstElementChild?.getAttribute("data-avatar-expression");
  expect(expression()).toBe("sleepy");
  view.rerender(face(true));
  expect(expression()).toBe("thinking");
  expect(list).not.toHaveBeenCalled();
  await act(async () => view.rerender(face(false)));
  expect(expression()).toBe(expected);
});
