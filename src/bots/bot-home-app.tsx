import {
  experimental_usePluginId as usePluginId,
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  useBbNavigate,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { useMemo } from "react";
import { ROLE_CHAT_PATH } from "./role-chat";
import { PEEK_PATH } from "./role-page-nav";
import { useOpenChat, useRoleContinuationsQuery } from "../chat/chat-view-app";
import { waitingForInput } from "../decisions/live-asks";
import { freshResults, useRoles } from "../interface/simple-mode-app";
import { latestBotChat, parentedThreadsNeedingTurnTime, resolveBotHome, teamContract, threadNeedsAction, turnTimesContract, type BotHome } from "../team/team";
import type { Placement } from "../team/team-lineage";

/** The sub-path that opens the "main chat" composer for a bot (the plain name starts a task). */
export const mainChatSubPath = (name: string) => `${name}/main`;
const EMPTY_CONTINUATIONS: Readonly<Record<string, string>> = {};
const EMPTY_THREADS: readonly PluginSidebarThread[] = [];

/**
 * Synchronous, race-free bot opener shared by the sidebar roster, Search, and the bot page.
 * Always opens the bot's actual latest eligible conversation (or starts a chat if none exist).
 */
export function useBotOpen(allThreads: readonly PluginSidebarThread[] = EMPTY_THREADS) {
  const navigate = useBbNavigate();
  const openChat = useOpenChat();
  const pluginId = usePluginId();
  const roles = useRoles();
  const continuations = useRoleContinuationsQuery();
  const continuationMap = continuations.data ?? EMPTY_CONTINUATIONS;
  const turnKey = parentedThreadsNeedingTurnTime(allThreads).join(",");
  const turnTimeIds = useMemo(() => (turnKey ? turnKey.split(",") : []), [turnKey]);
  const turnTimesQuery = useRpcQuery({
    contract: turnTimesContract,
    method: "listLastTurnTimes",
    input: { threadIds: turnTimeIds },
    enabled: turnTimeIds.length > 0,
  });
  const lastTurnTimes = turnTimesQuery.data;

  return useMemo(() => {
    const isRole = (name: string) => !roles.loaded || roles.names.includes(name);
    const openPage = (name: string) => navigate.toPluginPanel(PEEK_PATH, { subPath: name });
    const startMain = (name: string) => navigate.toPluginPanel(ROLE_CHAT_PATH, { subPath: mainChatSubPath(name) });
    const startTask = (name: string) => navigate.toPluginPanel(ROLE_CHAT_PATH, { subPath: name });
    const latest = (threads: readonly PluginSidebarThread[]) => latestBotChat(threads, continuationMap, lastTurnTimes);
    const actionable = (threads: readonly PluginSidebarThread[]) => threads.find((thread) => threadNeedsAction(thread));
    const targetFor = (threads: readonly PluginSidebarThread[]) => actionable(threads) ?? latest(threads);
    // The roster and Search must agree on the shortcut and its link destination.
    const shortcutFor = (threads: readonly PluginSidebarThread[]) => {
      const question = threads.find(waitingForInput);
      const actionTarget = question ?? actionable(threads);
      const result = question ? undefined : latest(freshResults(threads, lastTurnTimes, continuationMap));
      return { actionTarget, result, target: result ?? actionTarget ?? latest(threads) };
    };
    const href = (name: string, threads: readonly PluginSidebarThread[]) => {
      const target = targetFor(threads);
      if (target) return target.href;
      return isRole(name)
        ? `/plugins/${pluginId}/${ROLE_CHAT_PATH}/${encodeURIComponent(name)}/main`
        : `/plugins/${pluginId}/${PEEK_PATH}/${encodeURIComponent(name)}`;
    };
    const open = (name: string, threads: readonly PluginSidebarThread[]) => {
      const target = targetFor(threads);
      if (target) return openChat(target.id);
      return isRole(name) ? startMain(name) : openPage(name);
    };
    return { latest, shortcutFor, targetFor, href, open, startMain, startTask, openPage, lastTurnTimes };
  }, [navigate, openChat, pluginId, roles.loaded, roles.names, continuationMap, lastTurnTimes]);
}

export function useBotHomes(placements?: ReadonlyMap<string, Placement>) {
  const opener = useBotOpen();
  const roles = useRoles();
  const tasks = useRpcQuery({ contract: teamContract, method: "listRoleTasks", input: null });
  const continuations = useRoleContinuationsQuery();
  const { mutate: saveRoleHome } = useRpcMutation({
    contract: teamContract,
    method: "setRoleHome",
    optimistic({ role, threadId }, cache) {
      cache.update("listRoles", null, (current) =>
        current?.map((record) =>
          record.name === role
            ? { ...record, ...(threadId ? { home: threadId } : { home: undefined }) }
            : record,
        ),
      );
    },
  });
  const continuationData = continuations.data ?? (continuations.error != null ? {} : undefined);

  return useMemo(() => {
    const resolve = (name: string, threads: readonly PluginSidebarThread[]): BotHome | null => {
      if (!roles.loaded) return null;
      const role = roles.records.find((record) => record.name === name) ?? { name, home: undefined };
      const result = resolveBotHome({ role, threads, continuations: continuationData ?? {}, tasks: tasks.data ?? {}, placements });
      if (result.kind === "home") return result;
      return tasks.data === undefined || continuationData === undefined ? null : result;
    };
    const adopt = (name: string, threadId: string) =>
      saveRoleHome({ role: name, threadId }).then(() => true, () => false);
    return { ...opener, resolve, adopt };
  }, [opener, roles.loaded, roles.records, tasks.data, continuationData, placements, saveRoleHome]);
}
