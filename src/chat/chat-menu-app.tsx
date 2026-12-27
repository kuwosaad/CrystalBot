import { useBotProfiles } from "../bots/bot-profile-app";
import {
  experimental_Icon as Icon,
  experimental_ThreadActionsMenu as ThreadMenu,
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  type PluginAppBuilder,
  type PluginThreadActionsMenuProps,
} from "@get-bb/plugin-sdk/app";
import { useMemo } from "react";
import { chatMenuContract, mainChatItem } from "./chat-menu";
import { PEEK_PATH } from "../bots/role-page-nav";
import { roleSwitchContract } from "../bots/role-switch";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { useTeamMenu } from "../interface/simple-mode-app";
import { teamContract } from "../team/team";
import type { Placement } from "../team/team-lineage";
import { createExternalStore } from "../interface/ui-shared";

/** A "Make main chat" that the server refused, shown on that bot's page until dismissed. */
export interface MainChatFailure { threadId: string; message: string }
const failureStore = createExternalStore<Readonly<Record<string, MainChatFailure>>>({});
export const mainChatFailures = {
  report: (role: string, failure: MainChatFailure) => failureStore.update((map) => ({ ...map, [role]: failure })),
  clear(role: string) {
    if (!Object.hasOwn(failureStore.get(), role)) return;
    failureStore.update(({ [role]: _, ...rest }) => rest);
  },
  get: (role: string) => (Object.hasOwn(failureStore.get(), role) ? failureStore.get()[role] ?? null : null),
  subscribe: failureStore.subscribe,
};

/** Runs "Make main chat". bb's menus only log a failed action, so a refusal opens the bot's page and says why there. */
export async function makeMainChat(role: string, threadId: string, setHome: (role: string, threadId: string) => Promise<unknown>, openPage: () => void) {
  mainChatFailures.clear(role);
  try {
    await setHome(role, threadId);
  } catch (cause) {
    mainChatFailures.report(role, { threadId, message: cause instanceof Error && cause.message ? cause.message : "The main chat didn't change." });
    openPage();
  }
}

/** On a bot's page: why "Make main chat" didn't work, with Try again and Dismiss. */
export function MainChatNotice({ role, title }: { role: string; title: (threadId: string) => string }) {
  const { displayName } = useBotProfiles();
  const failures = failureStore.use();
  const failure = Object.hasOwn(failures, role) ? failures[role] : null;
  const setHome = useRpcMutation({ contract: teamContract, method: "setRoleHome" });
  if (!failure) return null;
  const button = "inline-flex min-h-11 items-center rounded-full px-3 text-[13px] outline-none ring-1 ring-border hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:min-h-8";
  const retry = () => void makeMainChat(role, failure.threadId, (targetRole, id) => setHome.mutate({ role: targetRole, threadId: id }), () => undefined);
  return (
    <div role="alert" data-main-chat-failure={failure.threadId} className="mt-3 rounded-[14px] px-3 py-2.5 text-sm ring-1 ring-destructive/40">
      <p className="m-0">Couldn’t make “{title(failure.threadId)}” {displayName(role)}’s main chat. {failure.message}</p>
      <div className="mt-2 flex gap-2">
        <button type="button" className={button} disabled={setHome.isPending} onClick={retry}>Try again</button>
        <button type="button" className={button} onClick={() => mainChatFailures.clear(role)}>Dismiss</button>
      </div>
    </div>
  );
}

interface MainChatData {
  placements: ReadonlyMap<string, Placement>;
  displayName: (name: string) => string;
  homes: Readonly<Record<string, string | undefined>>;
  continuations: Readonly<Record<string, string>>;
  tasks: Readonly<Record<string, unknown>>;
  ready: boolean;
  /** Chats whose place on the team couldn't be checked; their menu explains instead of guessing. */
  unknown: ReadonlySet<string>;
  setHome(role: string, threadId: string): Promise<unknown>;
}

/** Every linked part of a chat (just the chat when it never switched harness). */
function partsOf(threadId: string, continuations: Readonly<Record<string, string>>): string[] {
  const latest = continuations[threadId] ?? threadId;
  return [latest, ...Object.keys(continuations).filter((id) => continuations[id] === latest && id !== latest)];
}

/**
 * "Make main chat" in bb's own ⋯ menu for a bot's chats, next to bb's Rename,
 * Pin, Archive and Delete (with bb's own confirmation) and "Add to team as…"
 * for moving a chat to another bot. Pinning keeps a chat at the top of the
 * sidebar; the main chat is the one that opens when you tap the bot.
 */
export function registerChatMenu(app: PluginAppBuilder) {
  app.slots.experimental_threadAction<MainChatData>({
    id: "make-main-chat",
    title: "Make main chat",
    icon: "Star",
    group: "2_organize",
    order: 0,
    useData({ threadIds } = { threadIds: [], experimental_threads: [] }) {
      const { displayName } = useBotProfiles();
      const tasks = useSharedNullRpcQuery(teamContract, "listRoleTasks");
      const continuations = useSharedNullRpcQuery(roleSwitchContract, "roleContinuations");
      const setHome = useRpcMutation({ contract: teamContract, method: "setRoleHome" });
      const { roles, names, placements } = useTeamMenu();
      const homes = useMemo(() => Object.fromEntries(roles.records.map((role) => [role.name, role.home])), [roles.records]);
      const unlisted = useMemo(() => [...new Set([...threadIds, ...Object.keys(names.data ?? {})])].filter((id) => !placements.has(id)).slice(0, 200), [threadIds, names.data, placements]);
      const server = useRpcQuery({ contract: chatMenuContract, method: "chatPlacements", input: { threadIds: unlisted }, enabled: unlisted.length > 0 });
      const merged = useMemo(() => (server.data ? new Map([...placements, ...Object.entries(server.data)]) : placements), [placements, server.data]);
      const unknown = useMemo(() => new Set(server.error && !server.data ? unlisted : []), [server.error, server.data, unlisted]);
      return {
        placements: merged,
        unknown,
        homes,
        displayName,
        continuations: continuations.data ?? {},
        tasks: tasks.data ?? {},
        // Until tasks are known a task could look like an ordinary chat; offer nothing yet.
        ready: roles.loaded && tasks.data !== undefined && continuations.data !== undefined && (unlisted.length === 0 || server.data !== undefined || server.error != null),
        setHome: (role, threadId) => setHome.mutate({ role, threadId }),
      };
    },
    item({ thread, data, navigate }) {
      if (!data?.ready) return null;
      const disabledItem = (label: string, detail: string) => ({ label, detail, icon: "Star", disabled: true, run: () => undefined });
      if (data.unknown.has(thread.id)) return disabledItem("Make main chat", "Couldn't check this chat. Try again later");
      const placement = data.placements.get(thread.id);
      const result = mainChatItem({
        threadId: thread.id,
        archived: thread.archivedAt !== null,
        placement,
        home: placement?.kind === "agent" ? data.homes[placement.agent] : undefined,
        continuations: data.continuations,
        parts: partsOf(thread.id, data.continuations),
        tasks: data.tasks,
      });
      if (result.kind === "hidden") return null;
      if (result.kind === "disabled") return disabledItem(result.label, placement?.kind === "agent" && result.detail === `Already ${placement.agent}'s main chat` ? `Already ${data.displayName(placement.agent)}'s main chat` : result.detail);
      return {
        label: "Make main chat", detail: `Opens when you tap ${data.displayName(result.role)}`, icon: "Star",
        run: () => makeMainChat(result.role, thread.id, data.setHome, () => navigate.toPluginPanel(PEEK_PATH, { subPath: result.role })),
      };
    },
  });
}

/** bb's thread menu for one chat row, with a trigger that is always visible and 44 px on phones. */
export function ChatMenuButton({ target, title }: { target: PluginThreadActionsMenuProps["thread"]; title: string }) {
  return (
    <ThreadMenu
      thread={target}
      align="end"
      trigger={(props) => (
        <button
          {...props}
          type="button"
          aria-label={`Actions for ${title}`}
          data-chat-menu={target.id}
          className={`${props.className ?? ""} flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:size-8`}
        >
          <Icon name="MoreHorizontal" className="size-4" aria-hidden />
        </button>
      )}
    />
  );
}
