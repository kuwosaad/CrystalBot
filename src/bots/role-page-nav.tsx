import { PEEK_PATH } from "./role-page-path";
import { ROLE_CHAT_PATH } from "./role-chat";
import { useBotProfiles } from "./bot-profile-app";
import {
  type PluginAppBuilder,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { useMemo } from "react";
import { BOT_COLOR_OPTIONS, botColorIcon } from "./bot-colors";
import { useTeamMenu } from "../interface/simple-mode-app";
import type { Placement } from "../team/team-lineage";

/**
 * Getting to an agent's page from its chat, and back again. A thread that
 * belongs to a role (or is the Chief) gets a "<Role>'s page" button in its
 * header; the page remembers which thread you came from, so Back and
 * Open chat return there.
 */

export { PEEK_PATH } from "./role-page-path";
export const CHIEF_PAGE = "Chief";
const FROM_KEY =
  "running-threads-plus:peek-from";
const PANEL_KEY =
  `${FROM_KEY}:panel`;

// Browser Back reuses the original entry. The settings Back button
// navigates to a new entry instead, so pass its intent to the next mount.
let chiefOrigin: { threadId: string; key: string | undefined; row: string; offset: number; segment?: string; distance: number } | undefined;
let returningToChief: string | undefined;

export function markChiefBack(threadId: string) {
  returningToChief = threadId;
}

export function takeChiefReturn(threadId: string) {
  const explicitBack = returningToChief === threadId;
  returningToChief = undefined;
  if (chiefOrigin?.threadId !== threadId || (!explicitBack && chiefOrigin.key !== window.history.state?.key)) return undefined;
  const reading = chiefOrigin;
  chiefOrigin = undefined;
  return reading;
}

function sessionGet(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Remembers the thread a page was opened from, per browser tab. */
export function rememberPeekFrom(threadId: string | null) {
  try {
    chiefOrigin = undefined;
    const panel = window.location.pathname.match(/\/plugins\/[^/]+\/(chief|conversation)(?:\/(thr_[A-Za-z0-9_-]+))?\/?$/);
    if (threadId && (panel?.[1] === "chief" || panel?.[1] === "conversation")) {
      const view = document.querySelector<HTMLElement>(`[data-chief-view="${CSS.escape(threadId)}"] [data-page-scroll-viewport]`);
      if (view && view.scrollHeight - view.scrollTop - view.clientHeight > 1) {
        const bounds = view.getBoundingClientRect();
        const row = Array.from(view.querySelectorAll<HTMLElement>("[data-timeline-row-id]")).find((el) => {
          const rect = el.getBoundingClientRect();
          return rect.bottom > bounds.top && rect.top < bounds.bottom;
        });
        if (row?.dataset.timelineRowId) {
          const segment = row.closest<HTMLElement>("[data-earlier-chief-chat]");
          chiefOrigin = {
            threadId, key:
              window.history.state?.key, row: row.dataset.timelineRowId,
            offset: row.getBoundingClientRect().top - bounds.top,
            segment: segment?.dataset.earlierChiefChat,
            distance: segment ? segment.getBoundingClientRect().bottom - bounds.top : view.scrollHeight - view.scrollTop,
          };
        }
      }
    }
    const setOrRemove = (key: string, value: string | null) =>
      value ? window.sessionStorage.setItem(key, value) : window.sessionStorage.removeItem(key);
    setOrRemove(PANEL_KEY, threadId && panel ? `${panel[1]}/${panel[2] ?? ""}` : null);
    setOrRemove(FROM_KEY, threadId);
  } catch {
    // Private mode: Back falls back to the agent's current thread.
  }
}

export const peekPanel = () => sessionGet(PANEL_KEY)?.split("/") ?? [];
export const peekFrom = () => sessionGet(FROM_KEY);

/** The remembered chat is usable only if it still belongs to this bot. */
export function botPageOrigin(threads: readonly PluginSidebarThread[], placements: ReadonlyMap<string, Placement>, name: string) {
  const id = peekFrom();
  const placement = id ? placements.get(id) : undefined;
  return placement?.kind === "agent" && placement.agent === name ? threads.find((thread) => thread.id === id) : undefined;
}

/** True while the given agent's page is the open route. */
export function onAgentPage(agent: string, pathname = typeof window === "undefined" ? "" : window.location.pathname): boolean {
  try {
    const path = decodeURIComponent(pathname);
    return path.endsWith(`/${PEEK_PATH}/${agent}`) || path.endsWith(`/${PEEK_PATH}/${agent}/overview`) || path.endsWith(`/${ROLE_CHAT_PATH}/${agent}`) || path.endsWith(`/${ROLE_CHAT_PATH}/${agent}/main`);
  } catch {
    return false;
  }
}

const DOT_NEUTRAL = "rtp-role-dot";
const DOT_CHIEF = "rtp-role-dot-chief";

function dotIcon(fill: string, ring?: boolean) {
  return function RoleDot({ className }: { className?: string }) {
    return (
      <svg viewBox="0 0 16 16" className={className} aria-hidden="true">
        <circle cx="8" cy="8" r="5" fill={fill} />
        {ring && <circle cx="8" cy="8" r="6.5" fill="none" stroke={fill} strokeOpacity="0.35" />}
      </svg>
    );
  };
}

type NavData = { simpleMode: boolean; chiefColor: string | null; placements: ReadonlyMap<string, Placement>; colors: ReadonlyMap<string, string | null | undefined>; displayName: (name: string) => string };

export function registerRolePageNav(app: PluginAppBuilder) {
  // A dot per palette colour, so the header button carries the role's colour.
  for (const option of BOT_COLOR_OPTIONS) app.experimental_icons.register({ name: botColorIcon(option.id), component: dotIcon(option.swatch) });
  app.experimental_icons.register({ name: DOT_NEUTRAL, component: dotIcon("currentColor") });
  app.experimental_icons.register({ name: DOT_CHIEF, component: dotIcon(BOT_COLOR_OPTIONS[0].swatch, true) });

  app.slots.experimental_threadAction<NavData>({
    id: "role-page",
    title: "Bot page",
    icon: DOT_NEUTRAL,
    group: "0_role",
    placement: "header",
    useData() {
      const { displayName, data } = useBotProfiles();
      const { roles, simple, placements } = useTeamMenu();
      const colors = useMemo(() => new Map(roles.records.map((role) => [role.name, role.color])), [roles.records]);
      return { simpleMode: !simple.loaded || simple.mode === "simple", placements, chiefColor: data?.find(role => role.isCoordinator)?.color ?? null, colors, displayName };
    },
    item({ thread, data, navigate }) {
      const placement = data?.placements.get(thread.id);
      if (!data || data.simpleMode || (placement?.kind !== "agent" && placement?.kind !== "chief")) return null;
      const page = placement.kind === "chief" ? CHIEF_PAGE : placement.agent;
      return {
        label: `${data.displayName(page)}'s page`,
        icon: placement.kind === "chief" ? (data.chiefColor ? botColorIcon(data.chiefColor) : DOT_CHIEF) : botColorIcon(data.colors.get(page)),
        run: () => {
          rememberPeekFrom(thread.id);
          navigate.toPluginPanel(PEEK_PATH, { subPath: page });
        },
      };
    },
  });
}
