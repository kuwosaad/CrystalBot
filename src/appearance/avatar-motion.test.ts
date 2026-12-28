// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { mountFocus } from "../../plugins/focus-layout/focus";
import { AddBotSheet } from "../bots/add-bot-app";
import { BotLookSection } from "../bots/bot-look-app";
import { botLookSchema } from "../bots/bot-look";
import { BotAvatarView, StaticAskerAvatar, contourToPath, SHAPES, type AvatarDotInfo } from "./avatar-motion";

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...await importOriginal<typeof import("@get-bb/plugin-sdk/app")>(),
  experimental_Icon: () => null,
  experimental_useProviders: () => ({ status: "ready", providers: [] }),
  experimental_useRpcMutation: () => ({ mutate, isPending: false }),
  experimental_useRpcQuery: () => ({}),
  useBbNavigate: () => ({}),
  useSdk: () => ({}),
}));
vi.mock("../interface/shared-rpc-query", () => ({
  useSharedNullRpcQuery: () => ({ data: { animations: false } }),
}));
vi.mock("../interface/hotz-trial-app", () => ({ useHotzTrial: () => false }));
vi.mock("../bots/bot-profile-app", () => ({ useBotProfiles: () => ({ displayName: (name: string) => name }) }));
vi.mock("../bots/role-avatars-app", () => ({ useRoleAvatars: () => ({ avatarFor: () => null }) }));

const idle: AvatarDotInfo = { tone: "idle", label: "Idle", color: "#9ca3af" };
const running: AvatarDotInfo = { tone: "running", label: "Running", color: "#22a06b" };
const workingEyePath = contourToPath(SHAPES.attentive);
const openEyePath = contourToPath(SHAPES.neutral);

function eyePaths(root: ParentNode) {
  return Array.from(root.querySelectorAll("[data-avatar-eye]"), (eye) => eye.getAttribute("d"));
}

afterEach(() => {
  cleanup();
  mutate.mockReset();
  vi.unstubAllGlobals();
});

it.each(["full", "reduced", "off"] as const)("opens working and saved focused eyes with motion %s", (motion) => {
  const working = render(createElement(BotAvatarView, { name: "Chief", dot: running, motion }));
  const saved = render(createElement(BotAvatarView, { name: "Chief", dot: idle, motion, eyes: "focused" }));
  const explicit = render(createElement(BotAvatarView, { name: "Chief", dot: idle, motion, expression: "focused" }));
  const still = render(createElement(StaticAskerAvatar, { name: "Chief", eyes: "focused" }));

  expect(working.container.firstElementChild?.getAttribute("data-avatar-mood")).toBe("working");
  expect(eyePaths(working.container)).toEqual([workingEyePath, workingEyePath]);
  for (const { container } of [saved, explicit, still]) {
    expect(eyePaths(container)).toEqual([openEyePath, openEyePath]);
  }
});

it("animates the working gaze and settles on open eyes after an idle pose", async () => {
  const props = { name: "Builder", motion: "full", eyes: "sleepy" } as const;
  const { container, rerender } = render(createElement(BotAvatarView, { ...props, dot: idle }));
  const sleepyEyePath = contourToPath(SHAPES.sleepy);
  expect(eyePaths(container)).toEqual([sleepyEyePath, sleepyEyePath]);

  rerender(createElement(BotAvatarView, { ...props, dot: running }));
  const gaze = container.querySelector("[data-avatar-eye]")?.parentElement?.parentElement?.parentElement;
  await waitFor(() => {
    expect(eyePaths(container)).toEqual([workingEyePath, workingEyePath]);
    expect(gaze?.style.transform).toMatch(/^translate3d/);
  }, { timeout: 2000 });
});

it("copies open eyes and the working indicator into the phone Focus dock", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width:767px)",
    addEventListener: vi.fn(),
  }));
  const { container } = render(createElement("main", { "data-app-shell": "" },
    createElement("aside", { "data-sidebar": "panel", "data-state": "closed" },
      createElement("div", { "data-sidebar": "content" },
        createElement("div", { "data-classic-sidebar": "" },
          createElement("div", { "data-agent": "Editor" },
            createElement(BotAvatarView, { name: "Editor", dot: idle, motion: "full", eyes: "focused" })),
          createElement("div", { "data-agent": "Builder" },
            createElement(BotAvatarView, { name: "Builder", dot: running, motion: "full" }),
            createElement("span", { "data-dot": "running" })))))));
  const controller = new AbortController();
  const unmount = mountFocus({ signal: controller.signal });
  try {
    const dock = document.getElementById("focus-layout")!;
    const saved = dock.querySelector('[data-bot="Editor"]')!;
    const working = dock.querySelector('[data-bot="Builder"]')!;
    expect(eyePaths(container.querySelector('[data-agent="Editor"]')!)).toEqual([openEyePath, openEyePath]);
    expect(eyePaths(saved)).toEqual([openEyePath, openEyePath]);
    expect(eyePaths(working)).toEqual([workingEyePath, workingEyePath]);
    expect(saved.querySelectorAll("[data-fl-blink]")).toHaveLength(2);
    expect(working.querySelector(".fl-face-ring .fl-ring")).toBeTruthy();
  } finally {
    controller.abort();
    unmount();
  }
});

it("previews activity and shows a saved focused value as the single Idle choice", async () => {
  const saved = botLookSchema.parse({ shape: null, eyes: "focused" });
  const { container } = render(createElement(BotLookSection, { name: "Chief", ...saved }));
  const choices = within(screen.getByRole("group", { name: "Resting expression" }));

  const idleChoice = choices.getByRole("button", { name: "Idle", pressed: true });
  expect(choices.queryByRole("button", { name: "Working" })).toBeNull();
  const preview = screen.getByRole("combobox", { name: "Preview a mood" });
  const face = container.querySelector("[data-mood-preview]")!;
  fireEvent.change(preview, { target: { value: "working" } });
  expect(face.querySelector("[data-avatar-mood='working']")).toBeTruthy();
  expect(eyePaths(face)).toEqual([workingEyePath, workingEyePath]);
  fireEvent.change(preview, { target: { value: "waiting" } });
  expect(face.querySelectorAll("[data-avatar-attention-star]")).toHaveLength(2);
  fireEvent.change(preview, { target: { value: "idle" } });
  expect(eyePaths(face)).toEqual([openEyePath, openEyePath]);

  fireEvent.click(idleChoice);
  fireEvent.click(choices.getByRole("button", { name: "Curious" }));
  await waitFor(() => expect(mutate).toHaveBeenCalledExactlyOnceWith({ role: "Chief", eyes: "curious" }));
});

it("offers one neutral choice when creating a bot", () => {
  render(createElement(AddBotSheet, { projectId: null, close: vi.fn(), onNavigate: vi.fn() }));
  const options = within(screen.getByLabelText("Eyes")).getAllByRole("option");
  expect(options.filter((option) => option.getAttribute("value") === "neutral")).toHaveLength(1);
  expect(options.some((option) => option.getAttribute("value") === "focused")).toBe(false);
});
