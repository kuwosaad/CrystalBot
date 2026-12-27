import type { BbPluginApi } from "@get-bb/plugin-sdk";

/** The plugin's own skills, which `configure` must keep selecting for every thread. */
export const PLUGIN_SKILLS = ["crystalbot-team", "crystalbot"];

/**
 * The plugin's one `bb.agents.configure` hook. A bot chat gets the briefing
 * pinned when it started. A Chief chat gets its pinned briefing or, for older
 * Chief chats, the coordinator text; any old `takeoverKey` is ignored because
 * it holds a previous coordinator prompt. The rulebook is never injected: every
 * provider already reads the global rules file. bb's hook is synchronous, so
 * the current coordinator is read from a cache the server keeps fresh.
 */
export function registerAgentConfig(bb: BbPluginApi, deps: {
  briefing: (metadata: unknown) => string | undefined;
  isCoordinator: (threadId: string) => boolean;
  coordinatorText: string;
}) {
  bb.agents.configure((context) => {
    const id = context.thread?.id;
    const current = !!id && deps.isCoordinator(id);
    const chief = current || context.pluginMetadata.role === "parent-thread";
    const instructions = deps.briefing(context.pluginMetadata) ?? (chief ? deps.coordinatorText : undefined);
    return { tools: [], skills: [...PLUGIN_SKILLS], ...(instructions ? { instructions } : {}) };
  });
}
