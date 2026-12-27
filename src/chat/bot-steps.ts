import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { TEAM_NAME_MAX, type RoleRecord } from "../team/team";

export const CHAT_STEPS_PREFIX = "chat-steps:";

export function chatStepsKey(name: string): string {
  return `${CHAT_STEPS_PREFIX}${name.trim().toLocaleLowerCase()}`;
}

export function normalizeBotStepsKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

const botName = z.string().min(1).max(TEAM_NAME_MAX).regex(/\S/);

export const botStepsContract = defineRpcContract({
  listBotSteps: {
    input: z.null(),
    output: z.record(z.string(), z.boolean()),
    tags: () => ["chat-steps"],
  },
  setBotSteps: {
    input: z.object({
      role: botName,
      show: z.boolean(),
    }).strict(),
    output: z.object({
      role: z.string(),
      show: z.boolean(),
    }).strict(),
  },
});

export interface BotStepsDeps {
  findRole: (name: string) => Promise<RoleRecord | null>;
  coordinatorRole: () => Promise<RoleRecord | null>;
}

export function registerBotStepsRpc(bb: BbPluginApi, deps: BotStepsDeps) {
  bb.rpc.register(botStepsContract, {
    async listBotSteps() {
      const keys = await bb.storage.kv.list(CHAT_STEPS_PREFIX);
      const pairs = await Promise.all(keys.map(async (key) => [key, await bb.storage.kv.get<unknown>(key)] as const));
      const result: Record<string, boolean> = {};
      for (const [key, value] of pairs) {
        if (!key.startsWith(CHAT_STEPS_PREFIX) || typeof value !== "boolean") continue;
        const bot = key.slice(CHAT_STEPS_PREFIX.length);
        if (bot) result[bot] = value;
      }
      return result;
    },
    async setBotSteps({ role, show }) {
      const trimmed = role.trim();
      const key = normalizeBotStepsKey(trimmed);
      let canonical: string;
      if (key === "chief") {
        const coordinator = await deps.coordinatorRole();
        canonical = coordinator?.name ?? "Chief";
      } else {
        const existing = await deps.findRole(trimmed);
        if (!existing) throw new Error(`Bot "${trimmed}" doesn’t exist.`);
        canonical = existing.name;
      }
      await bb.storage.kv.set(chatStepsKey(canonical), show);
      bb.rpc.experimental_invalidate(["chat-steps"]);
      return { role: canonical, show };
    },
  });
}
