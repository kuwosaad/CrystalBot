import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { Placement } from "../team/team-lineage";

/** How "Make main chat" shows in a chat's ⋯ menu. */
export type MainChatItem =
  | { kind: "hidden" }
  | { kind: "disabled"; label: string; detail: string }
  | { kind: "enabled"; role: string };

/**
 * Pure: whether this chat can become its bot's main chat. The server checks
 * the same rules again (setRoleHome); this only explains them up front, so a
 * task or a helper is never quietly turned into a main chat.
 */
export function mainChatItem(input: {
  threadId: string;
  archived: boolean;
  placement: Placement | undefined;
  /** The bot's saved main chat, if any. */
  home: string | undefined;
  /** Saved main chat → its latest linked part, after a harness switch. */
  continuations: Readonly<Record<string, string>>;
  /** Every linked part of this chat, oldest first. */
  parts: readonly string[];
  tasks: Readonly<Record<string, unknown>>;
}): MainChatItem {
  const { placement } = input;
  if (placement?.kind !== "agent") return { kind: "hidden" };
  const home = input.home;
  if (home && (home === input.threadId || input.continuations[home] === input.threadId)) {
    return { kind: "disabled", label: "Main chat", detail: `Already ${placement.agent}'s main chat` };
  }
  if (input.parts.some((part) => input.tasks[part])) {
    return { kind: "disabled", label: "Make main chat", detail: "A task can't be the main chat. Start a main chat instead" };
  }
  if (placement.source !== "manual") {
    return { kind: "disabled", label: "Make main chat", detail: "It's a helper inside another chat" };
  }
  if (input.archived) return { kind: "disabled", label: "Make main chat", detail: "Unarchive it first" };
  return { kind: "enabled", role: placement.agent };
}

const threadId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const target = z.object({
  id: threadId,
  projectId: z.string(),
  parentThreadId: threadId.nullable(),
  parentNotifications: z.enum(["auto", "off", "stuck"]),
  archivedAt: z.number().nullable(),
  pinnedAt: z.number().nullable(),
  sectionId: z.string().nullable(),
  isUnread: z.boolean(),
  status: z.enum(["active", "error", "idle", "pending", "starting", "stopping"]),
  environment: z.object({ id: z.string(), path: z.string().nullable() }).strict().nullable(),
}).strict();
const placement = z.union([
  z.object({ kind: z.literal("chief") }).strict(),
  z.object({ kind: z.literal("agent"), agent: z.string(), source: z.enum(["manual", "inherited"]) }).strict(),
  z.object({ kind: z.literal("chief-helper") }).strict(),
  z.object({ kind: z.literal("other") }).strict(),
]);

export const chatMenuContract = defineRpcContract({
  /**
   * What bb's thread menu needs for each listed chat, read from bb itself, so
   * every chat on a bot's page gets the menu, including ones bb's sidebar no
   * longer lists. `missing`: bb says the chat is gone (deleted or not found).
   * `unavailable`: bb couldn't be asked; nothing is known.
   */
  chatMenuTargets: {
    input: z.object({ threadIds: z.array(threadId).max(200) }).strict(),
    output: z.object({ targets: z.array(target).max(200), missing: z.array(threadId).max(200), unavailable: z.array(threadId).max(200) }).strict(),
    tags: () => ["team-names", "chat-menu"],
  },
  /**
   * Where chats sit on the team, from the same resolver the main-chat guard
   * uses, for chats bb's sidebar doesn't list (so their menus can still offer
   * or explain "Make main chat").
   */
  chatPlacements: {
    input: z.object({ threadIds: z.array(threadId).max(200) }).strict(),
    output: z.record(threadId, placement),
    tags: () => ["team-names", "team-lineage", "chat-menu"],
  },
});

/** bb answered "not found" (the same test the main-chat check uses). Anything else is unknown. */
export function isThreadNotFound(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const response = error as { status?: unknown; statusCode?: unknown } | null;
  const status = response?.status ?? response?.statusCode;
  if (typeof status === "number") return status === 404;
  return /\bHTTP 404\b|thread_not_found|Thread not found/i.test(message);
}

/** Before replacing a chat, confirm absence in both active and archived listings. */
export async function existingThread(bb: BbPluginApi, threadId: string) {
  try {
    return await bb.sdk.threads.get({ threadId });
  } catch (error) {
    if (!isThreadNotFound(error)) throw error;
    const found = await Promise.all([false, true].map(archived =>
      bb.sdk.threads.list({ threadIds: [threadId], includeHidden: true, archived, limit: 1 })));
    if (found.some(rows => rows.length > 0)) throw error;
    return null;
  }
}

export function registerChatMenuRpc(bb: BbPluginApi, deps: { placements(): Promise<ReadonlyMap<string, Placement>> }) {
  bb.rpc.register(chatMenuContract, {
    async chatMenuTargets({ threadIds }) {
      const targets: z.infer<typeof target>[] = [];
      const missing: string[] = [];
      const unavailable: string[] = [];
      await Promise.all(threadIds.map(async (id) => {
        let thread: Awaited<ReturnType<typeof bb.sdk.threads.get>>;
        try {
          thread = await bb.sdk.threads.get({ threadId: id });
        } catch (error) {
          (isThreadNotFound(error) ? missing : unavailable).push(id);
          return;
        }
        if (thread.deletedAt !== null) { missing.push(id); return; }
        targets.push({
          id: thread.id,
          projectId: thread.projectId,
          parentThreadId: thread.parentThreadId,
          parentNotifications: thread.parentNotifications,
          archivedAt: thread.archivedAt,
          pinnedAt: thread.pinnedAt,
          sectionId: thread.sectionId,
          isUnread: thread.latestAttentionAt > (thread.lastReadAt ?? 0),
          status: thread.status,
          // bb names a checkout path only in its sidebar data; without it, path-based items stay off.
          environment: thread.environmentId ? { id: thread.environmentId, path: null } : null,
        });
      }));
      const order = (list: string[]) => threadIds.filter((id) => list.includes(id));
      return { targets: threadIds.flatMap((id) => targets.filter((item) => item.id === id)), missing: order(missing), unavailable: order(unavailable) };
    },
    async chatPlacements({ threadIds }) {
      const map = await deps.placements();
      return Object.fromEntries(threadIds.flatMap((id) => {
        const found = map.get(id);
        return found ? [[id, found]] : [];
      }));
    },
  });
}
