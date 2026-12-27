import { createHash } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const prefix = "role-briefing:";
const metadata = z.object({ roleBriefingKey: z.string().regex(/^[a-f0-9]{64}$/) });

export function createRoleBriefings(bb: BbPluginApi) {
  const cache = new Map<string, string>();
  const kv = bb.storage.kv;
  void kv.list(prefix).then((keys) => Promise.all(keys.map(async (key) => {
    const text = await kv.get<string>(key);
    if (typeof text === "string") cache.set(key.slice(prefix.length), text);
  }))).catch((error: unknown) => bb.log.warn(`Couldn’t load bot briefings: ${String(error)}`));

  return {
    async pin(text: string) {
      const roleBriefingKey = createHash("sha256").update(text).digest("hex");
      if (!cache.has(roleBriefingKey)) {
        await kv.set(prefix + roleBriefingKey, text);
        cache.set(roleBriefingKey, text);
      }
      return { roleBriefingKey };
    },
    read(value: unknown) {
      const parsed = metadata.safeParse(value);
      return parsed.success ? cache.get(parsed.data.roleBriefingKey) : undefined;
    },
  };
}
