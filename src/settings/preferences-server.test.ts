import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerCrystalBotPreferences } from "./preferences-server";
import { GLASS_PLUGIN } from "../interface/companions";

function fixture(withCompanion: boolean, enabled = true) {
  const updateSettings = vi.fn(async ({ values }) => ({ values }));
  const getSettings = vi.fn(async () => ({ values: { replies: false, results: true, other: "private" } }));
  const plugins = withCompanion ? [{ id: GLASS_PLUGIN, status: "running", enabled }] : [];
  const { bb, harness } = createFakePluginHost({ sdk: {
    plugins: { list: async () => ({ plugins }) as never, getSettings: getSettings as never, updateSettings: updateSettings as never },
  } });
  const save = vi.fn();
  registerCrystalBotPreferences(bb, save);
  return { harness, save, updateSettings, getSettings };
}

it("uses only the existing master key in a bundled install and stores choices independently", async () => {
  const { harness, save } = fixture(false);
  const rpc = harness.behavior.callRpc.bind(harness.behavior);
  await rpc("setGlassChoice", { mode: "bundled", key: "replies", enabled: false });
  await rpc("setGlassMaster", { mode: "bundled", enabled: false });
  expect(save).toHaveBeenCalledExactlyOnceWith("liquidGlass", false);
  expect(await rpc("glassOptions", null)).toEqual({ mode: "bundled", choices: { replies: false } });
  expect(await rpc("glassPaint", null)).toEqual({ companionOn: true, choices: { replies: false } });
});

it("defaults to the existing companion look, preserves its choices, and only writes an allowlisted key", async () => {
  const { harness, save, updateSettings } = fixture(true);
  const rpc = harness.behavior.callRpc.bind(harness.behavior);
  expect(await rpc("glassOptions", null)).toEqual({ mode: "companion", choices: { replies: false, results: true } });
  expect(await rpc("glassPaint", null)).toMatchObject({ companionOn: true });
  await rpc("setGlassMaster", { mode: "companion", enabled: false });
  expect(await rpc("glassPaint", null)).toMatchObject({ companionOn: false });
  expect(save).not.toHaveBeenCalled();
  expect(updateSettings).not.toHaveBeenCalled();
  await expect(rpc("setGlassChoice", { mode: "companion", key: "other", enabled: true })).rejects.toThrow();
  expect(updateSettings).not.toHaveBeenCalled();
  await rpc("setGlassChoice", { mode: "companion", key: "results", enabled: false });
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ pluginId: GLASS_PLUGIN, values: { results: false } });
});

it("rejects writes from a stale page when the companion is disabled", async () => {
  const { harness, updateSettings, getSettings } = fixture(true, false);
  const rpc = harness.behavior.callRpc.bind(harness.behavior);
  expect(await rpc("glassOptions", null)).toEqual({ mode: "disabled", choices: {} });
  await expect(rpc("setGlassChoice", { mode: "companion", key: "results", enabled: false })).rejects.toThrow();
  expect(getSettings).not.toHaveBeenCalled();
  expect(updateSettings).not.toHaveBeenCalled();
});
