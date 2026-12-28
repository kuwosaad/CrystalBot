// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { afterEach, expect, it, vi } from "vitest";
import { keys } from "../../plugins/liquid-glass/choices";
import { wallpaperContract } from "../appearance/wallpaper-contract";
import { botStepsContract } from "../chat/bot-steps";
import { harnessAvailabilityContract } from "../bots/role-chat";
import { botDefaultsContract, teamContract } from "../team/team";
import { glassGroups } from "./glass-groups";
import { crystalBotSettingsContract, CRYSTALBOT_SETTINGS_PATH } from "./preferences";
import { CrystalBotSettings, registerCrystalBotSettings } from "./settings-app";

afterEach(cleanup);

function setup(bundled = false) {
  const glass = { companionOn: true, choices: {} };
  const choices = { replies: false, results: true, edges: true, lens: true, reflections: true };
  const fails = vi.fn(() => { throw new Error("failed"); });
  const ui = renderSlot({ component: CrystalBotSettings }, {}, {
    settings: { liquidGlass: bundled, animations: true, chatBubbles: true, largerText: true, autoCompactBotChats: false },
    experimental_rpcContract: { ...crystalBotSettingsContract, ...teamContract, ...botStepsContract, ...botDefaultsContract, ...harnessAvailabilityContract, ...wallpaperContract },
    rpc: {
      glassPaint: () => glass,
      glassOptions: () => ({ mode: bundled ? "bundled" : "companion", choices }),
      setGlassMaster: ({ enabled }: { enabled: boolean }) => { glass.companionOn = enabled; return enabled; },
      setCommonPreference: fails,
      listRoles: () => [{ name: "Builder", description: "Builds things", eyes: null, color: null, createdAt: 1 }],
      installedHarnesses: () => ({ ids: [] }),
      assignmentDefault: () => null,
      getSimpleMode: () => ({ on: true, animations: true, chiefThreadId: null }),
      listBotSteps: () => ({}),
      getWallpaper: () => ({ wallpaper: null, source: null, revision: "0" }),
    } as never,
  });
  return { ...ui, fails };
}

it("shows only standalone sections and keeps a failed save on the saved value", async () => {
  const ui = setup();
  const nav = within(ui.getByRole("navigation", { name: "Settings sections" }));
  expect(nav.getAllByRole("button").map(button => button.textContent)).toEqual(["General", "Bots"]);
  fireEvent.click(nav.getByRole("button", { name: "Bots" }));
  expect(document.activeElement).toBe(ui.getByRole("heading", { name: "Bots" }));
  const toggle = ui.getByRole("switch", { name: "Chat bubbles" });
  fireEvent.click(toggle);
  expect((await ui.findByRole("alert")).textContent).toBe("Couldn’t save Chat bubbles. Try again.");
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(ui.fails).toHaveBeenCalledWith({ key: "chatBubbles", enabled: false });
});

it("puts section navigation and settings inside a full-width keyboard-scrollable region", () => {
  const ui = setup();
  const scrollRegion = ui.getByRole("region", { name: "CrystalBot settings" });
  expect(scrollRegion.tabIndex).toBe(0);
  expect(Array.from(scrollRegion.classList)).toEqual(expect.arrayContaining(["w-full", "flex-1", "min-h-0", "overflow-y-auto"]));
  expect(scrollRegion.className).not.toContain("max-w-");
  const content = within(scrollRegion);
  expect(content.getByRole("navigation", { name: "Settings sections" }).classList.contains("sticky")).toBe(true);
  expect(content.getByRole("region", { name: "Bots" })).toBeDefined();
});

it("keeps the existing companion look and choices until Glass is explicitly paused", async () => {
  const ui = setup();
  const master = await ui.findByRole("switch", { name: "Glass" });
  expect(master.getAttribute("aria-checked")).toBe("true");
  for (const details of Array.from(ui.container.querySelectorAll("details"))) details.open = true;
  const result = ui.getByRole("switch", { name: "Result cards" });
  expect(result.getAttribute("aria-checked")).toBe("true");
  expect(result.getAttribute("aria-disabled")).toBe("true");
  expect(ui.getByText(/Turn on Bot replies first/)).toBeDefined();
  fireEvent.click(master);
  await waitFor(() => expect(master.getAttribute("aria-checked")).toBe("false"));
  expect(result.getAttribute("aria-checked")).toBe("true");
  expect(ui.getAllByText(/Paused while Glass is off/)).toHaveLength(29);
  fireEvent.click(master);
  await waitFor(() => expect(master.getAttribute("aria-checked")).toBe("true"));
  expect(result.getAttribute("aria-disabled")).toBe("true");
});

it("covers every Glass choice exactly once", () => {
  expect(glassGroups.flatMap(group => Object.keys(group.controls)).sort()).toEqual([...keys].sort());
});

it("registers one settings page and opens it from the BB plugin settings link", async () => {
  const app = await loadPluginApp(definePluginApp(builder => registerCrystalBotSettings(builder)));
  expect(app.navPanels.map(panel => panel.path)).toEqual([CRYSTALBOT_SETTINGS_PATH]);
  const ui = renderSlot(app.settingsSections[0]!, {});
  fireEvent.click(ui.getByRole("button", { name: "Open CrystalBot settings" }));
  expect(ui.inspection.navigateCalls).toEqual([expect.objectContaining({ method: "toPluginPanel", path: CRYSTALBOT_SETTINGS_PATH })]);
});

it("opens bundled controls and previews Clear for a selected bot without a photo", async () => {
  const ui = setup(true);
  const master = await ui.findByRole("switch", { name: "Glass" });
  expect(master.getAttribute("aria-checked")).toBe("true");
  fireEvent.change(await ui.findByLabelText("Choose a bot"), { target: { value: "Builder" } });
  expect(await ui.findByText("Settings for Builder")).toBeDefined();
  expect(ui.getByLabelText("Provider")).toBeDefined();
  fireEvent.click(await ui.findByRole("button", { name: "Wallpaper" }));
  fireEvent.click(await ui.findByRole("button", { name: "Rich" }));
  expect((ui.getByLabelText("Glass tint") as HTMLInputElement).value).toBe("60");
  fireEvent.click(ui.getByRole("button", { name: "Clear" }));
  expect((ui.getByLabelText("Glass tint") as HTMLInputElement).value).toBe("0");
  expect((ui.getByLabelText("Glass opacity") as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(ui.getByRole("button", { name: "Cancel" }));
  expect(ui.queryByRole("dialog")).toBeNull();
  expect(ui.queryAllByRole("alert")).toHaveLength(0);
});
