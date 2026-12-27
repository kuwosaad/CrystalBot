import { defineRpcContract, type BbPluginApi, type MessageDispatchHookContext } from "@get-bb/plugin-sdk";
import { z } from "zod";

const command = z.object({
  name: z.string(), source: z.enum(["skill", "command"]), origin: z.enum(["builtin", "project", "user"]),
  description: z.string().nullable(), argumentHint: z.string().nullable(), pluginId: z.string().optional(),
  submitOnSelect: z.boolean(),
});
export type Command = z.infer<typeof command>;
const counts = z.record(z.string(), z.number().int().nonnegative());
const countsKey = "slash-skill-counts";
export const catalogContract = defineRpcContract({
  slashCatalog: {
    input: z.object({
      projectId: z.string(), provider: z.string(), threadId: z.string().optional(),
      environmentId: z.string().optional(), hostId: z.string().optional(),
    }).strict(),
    output: z.object({ commands: z.array(command), counts }).strict(),
  },
});

// BB lets the project catalog own a name when the session advertises it too.
export function combine(catalog: Command[], session: Command[]) {
  const names = new Set(catalog.map(item => item.name));
  return [...catalog, ...session.filter(item => !names.has(item.name))];
}

export function registerSkillCatalog(bb: BbPluginApi) {
  const read = async () => counts.catch({}).parse(await bb.storage.kv.get(countsKey));
  bb.rpc.register(catalogContract, {
    async slashCatalog({ projectId, provider, environmentId, hostId, threadId }) {
      const route = environmentId ? { environmentId } : hostId ? { hostId } : {};
      const [catalog, head, usage] = await Promise.all([
        bb.sdk.projects.commands({ projectId, provider, ...route }),
        threadId ? bb.sdk.threads.experimental_headState({ threadId }) : null,
        read().catch(() => ({})),
      ]);
      return { commands: combine(catalog.commands, head?.providerCommands ?? []), counts: usage };
    },
  });

  // Count only user-authored skill pills at dispatch, including queued messages.
  // Serialize writes across chats without making sends wait for storage.
  let writes = Promise.resolve();
  return ({ input, initiator, queuedMessages }: MessageDispatchHookContext) => {
    const blocks = queuedMessages.length
      ? queuedMessages.flatMap(row => row.initiator === "user" ? row.content : [])
      : initiator === "user" ? input.blocks : [];
    const names: string[] = [];
    for (const block of blocks) {
      if (block.type !== "text" || block.visibility) continue;
      for (const { resource } of block.mentions ?? []) {
        if (resource.kind === "command" && resource.source === "skill") names.push(resource.name);
      }
    }
    if (!names.length) return;
    writes = writes.then(async () => {
      const usage = new Map(Object.entries(await read()));
      for (const name of names) usage.set(name, (usage.get(name) ?? 0) + 1);
      await bb.storage.kv.set(countsKey, Object.fromEntries(usage));
    }).catch(() => bb.log.warn("Couldn’t save skill counts."));
  };
}
