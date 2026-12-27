import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const TITAN_PLUGIN = "titan-memory";
export const GLASS_PLUGIN = "hotz-liquid-glass";

/** Include disabled plugins. A failed lookup cannot prove a plugin is absent. */
export async function installedPluginIds(bb: BbPluginApi) {
  try {
    const { plugins } = await bb.sdk.plugins.list();
    return new Set(plugins.map(plugin => plugin.id));
  } catch {
    return null;
  }
}

export async function pluginInstalled(bb: BbPluginApi, id: string): Promise<boolean> {
  return (await installedPluginIds(bb))?.has(id) ?? true;
}

export const companionsContract = defineRpcContract({
  installedCompanions: {
    input: z.null(),
    output: z.object({ glass: z.boolean(), focus: z.boolean() }).strict(),
    tags: () => ["companions"],
  },
});
