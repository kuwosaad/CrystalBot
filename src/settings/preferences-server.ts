import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { keys, type Choice } from "../../plugins/liquid-glass/choices";
import { GLASS_PLUGIN } from "../interface/companions";
import { crystalBotSettingsContract, readGlassChoices, type commonKeys } from "./preferences";

const companionGlassPreference = "appearance:companion-glass-enabled";
const choiceKey = (key: Choice) => `appearance:glass-choice:${key}`;

export function registerCrystalBotPreferences(
  bb: BbPluginApi,
  save: (key: typeof commonKeys[number] | "liquidGlass", value: boolean) => Promise<unknown>,
) {
  async function mode() {
    const { plugins } = await bb.sdk.plugins.list();
    const glass = plugins.find(plugin => plugin.id === GLASS_PLUGIN);
    if (!glass) return "bundled" as const;
    return glass.enabled && glass.status === "running" ? "companion" as const : "disabled" as const;
  }
  async function bundledChoices() {
    const values = await Promise.all(keys.map(async key => [key, await bb.storage.kv.get(choiceKey(key))] as const));
    return readGlassChoices(Object.fromEntries(values));
  }
  bb.rpc.register(crystalBotSettingsContract, {
    async glassPaint() {
      return {
        // The historical CrystalBot switch had no effect on a companion installation.
        // Leave its existing appearance alone until the user explicitly changes it.
        companionOn: (await bb.storage.kv.get(companionGlassPreference)) !== false,
        choices: await bundledChoices(),
      };
    },
    async glassOptions() {
      const current = await mode();
      const choices = current === "companion"
        ? readGlassChoices((await bb.sdk.plugins.getSettings({ pluginId: GLASS_PLUGIN })).values)
        : current === "bundled" ? await bundledChoices() : {};
      return { mode: current, choices };
    },
    async setCommonPreference({ key, enabled }, { experimental_caller }) {
      if (experimental_caller.kind !== "client") throw new Error("Open CrystalBot settings in BB.");
      await save(key, enabled);
      return enabled;
    },
    async setGlassMaster({ mode: expected, enabled }, { experimental_caller }) {
      if (experimental_caller.kind !== "client") throw new Error("Open CrystalBot settings in BB.");
      if (await mode() !== expected) throw new Error("Glass availability changed. Reopen CrystalBot settings.");
      if (expected === "bundled") await save("liquidGlass", enabled);
      else await bb.storage.kv.set(companionGlassPreference, enabled);
      bb.rpc.experimental_invalidate(["crystalbot-settings"]);
      return enabled;
    },
    async setGlassChoice({ mode: expected, key, enabled }, { experimental_caller }) {
      if (experimental_caller.kind !== "client") throw new Error("Open CrystalBot settings in BB.");
      if (await mode() !== expected) throw new Error("Glass availability changed. Reopen CrystalBot settings.");
      if (expected === "companion") {
        const result = await bb.sdk.plugins.updateSettings({ pluginId: GLASS_PLUGIN, values: { [key]: enabled } });
        if (result.values[key] !== enabled) throw new Error("Could not save the Glass choice.");
      } else {
        await bb.storage.kv.set(choiceKey(key), enabled);
      }
      bb.rpc.experimental_invalidate(["crystalbot-settings"]);
      return enabled;
    },
  });
}
