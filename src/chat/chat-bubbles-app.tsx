import {
  experimental_useSidebarThreads as useSidebarThreads,
  useComposer,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo, useRef } from "react";
import { chatBubblesContract } from "./chat-bubbles-contract";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { teamContract, type RoleRecord } from "../team/team";
import { EMPTY_LINEAGE, type Lineage, type LineageThread } from "../team/team-lineage";
import { resolveThreadBot, useStyleSheet } from "../interface/ui-shared";

const STYLE_ID = "bb-running-threads-chat-bubbles-css";

export interface BubbleTintSpec {
  kind: "chief" | "role" | "neutral";
  roleName: string | null;
  tint: string;
  mixLight: string;
  mixDark: string;
  borderLight: string;
  borderDark: string;
}

const CHIEF_TINT: BubbleTintSpec = {
  kind: "chief",
  roleName: "Chief",
  tint: "#52525b",
  mixLight: "6.5%",
  mixDark: "16%",
  borderLight: "16%",
  borderDark: "30%",
};

const NEUTRAL_TINT: BubbleTintSpec = {
  kind: "neutral",
  roleName: null,
  tint: "#71717a",
  mixLight: "4.5%",
  mixDark: "10%",
  borderLight: "12%",
  borderDark: "22%",
};

const ROLE_MIX = {
  mixLight: "7.5%",
  mixDark: "16.5%",
  borderLight: "19%",
  borderDark: "34%",
};

/**
 * Resolves the assistant chat bubble tint for a thread from its live team
 * placement (Chief, assigned/inherited role, or neutral when un-roled).
 */
export function resolveBubbleTint({
  threadId,
  threads,
  chiefThreadId,
  chiefColor,
  teamNames,
  roles,
  lineage = EMPTY_LINEAGE,
}: {
  threadId: string;
  threads: readonly LineageThread[];
  chiefThreadId: string | null;
  chiefColor?: string | null;
  teamNames: Readonly<Record<string, string>>;
  roles: readonly Pick<RoleRecord, "name" | "color">[];
  lineage?: Lineage;
}): BubbleTintSpec {
  const bot = resolveThreadBot({ threadId, threads, chiefThreadId, chiefColor, teamNames, roles, lineage });
  if (bot?.kind === "chief") {
    return bot.hasCustomColor ? { kind: "chief", roleName: "Chief", tint: bot.tintHex, ...ROLE_MIX } : CHIEF_TINT;
  }
  if (bot?.kind === "agent") {
    return { kind: "role", roleName: bot.name, tint: bot.tintHex, ...ROLE_MIX };
  }
  return NEUTRAL_TINT;
}

export const CHAT_BUBBLES_CSS = `
@media (pointer:coarse) and (width < 768px) {
  /* Keep the host row in flow. Borrow 8px of the bubble gutter on each side,
     including in Chief's shorter document rows. Leave message links alone. */
  [data-thread-window] [data-message-column] .relative > .absolute:has(> .overflow-hidden > button[aria-label="Message actions"]) {
    margin-inline:0; top:-8px; height:min(44px, calc(100% + 16px));
    /* Chief clips the user row exactly at its bottom edge. */
    &:is(.chief-document-chat [data-message-column=""] *) { height:calc(100% + 8px) }
    & > .overflow-hidden {
      margin:0; padding:0; gap:0; height:100%;
      & > button {
        width:44px; height:100%; margin:0; padding:0; opacity:1;
        color:var(--wallpaper-text-muted,var(--muted-foreground));
      }
    }
  }
}
/* A collapsed message from another chat previews one line. End it with an
   ellipsis instead of cutting the last word at the edge. */
[data-thread-window] [data-timeline-row-id*=":user-seed:"] > div.rounded-md .truncate > [data-markdown-preview] {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

[data-thread-window][data-bb-chat-bubbles="on"] {
  & [data-timeline-row-id*=":assistant:"] > [data-message-column] {
    & > [data-sidebar-swipe-selectable] {
      width: fit-content;
      min-width: 36px;
      max-width: min(100%, 620px);
      border-radius: 16px;
      padding: 10px 14px;
      background-color: color-mix(in oklab, var(--bb-bubble-tint, #71717a) var(--bb-bubble-mix-light, 7%), var(--background));
      border: 1px solid color-mix(in oklab, var(--bb-bubble-tint, #71717a) var(--bb-bubble-border-light, 17%), var(--border));
      transition: background-color 220ms cubic-bezier(.2,.8,.2,1), border-color 220ms cubic-bezier(.2,.8,.2,1);

      .dark & {
        background-color: color-mix(
          in oklab,
          var(--bb-bubble-tint, #71717a) var(--bb-bubble-mix-dark, 16.5%),
          color-mix(in oklab, var(--foreground) 4.5%, var(--background))
        );
        border-color: color-mix(in oklab, var(--bb-bubble-tint, #71717a) var(--bb-bubble-border-dark, 34%), var(--border));
      }

      &:has(pre, table, img, iframe, [data-result-card], [data-wide-block], [data-inline-vis-frame], [data-inline-vis-document]) {
        width: 100%;
        max-width: 100%;
      }

      /* Leave room for the preview on phones, including with the wider wallpaper padding. */
      &:has([data-wide-block="fill"]) {
        padding-inline: min(14px, 3%) !important;
      }

      /* A full-width preview must not change the inset of the surrounding text. */
      @media (pointer:coarse) and (width < 768px) {
        &, &:has([data-wide-block="fill"]) { padding-inline:14px !important }
      }

      & [data-markdown-preview] {
        & > :first-child {
          margin-top: 0;
        }

        & > :last-child {
          margin-bottom: 0;
        }
      }

      @media (prefers-reduced-motion: reduce) {
        transition: none;
      }
    }

    & > .relative {
      margin-top: 2px;
      padding-left: 4px;
    }
  }

  & [data-timeline-row-id*=":user-seed:"] > [data-message-column] .group\\/message > div > div:first-child {
    border-radius: 16px;
    padding: 10px 14px;
    background-color: color-mix(in oklab, var(--foreground) 5.5%, var(--background));
    border-color: color-mix(in oklab, var(--foreground) 11%, transparent);

    .dark & {
      background-color: color-mix(in oklab, var(--foreground) 11.5%, var(--background));
      border-color: color-mix(in oklab, var(--foreground) 17%, transparent);
    }
  }

  & [data-timeline-row-id*=":assistant:"] > [data-message-column] > [data-sidebar-swipe-selectable],
  & [data-timeline-row-id*=":user-seed:"] > [data-message-column] .group\\/message > div > div:first-child {
    box-sizing: border-box;
    overflow-x: clip;

    /* BB centers wide blocks past the column with inline styles, even inside plugin wrappers. */
    & [data-wide-block] {
      width: 100% !important;
      max-width: 100% !important;
      margin-inline: 0 !important;
    }

    & [data-markdown-preview] {
      & > * {
        margin-left: 0 !important;
        margin-right: 0 !important;
        max-width: 100% !important;
      }

      & div:has(> table) {
        width: 100% !important;
        max-width: 100% !important;
        overflow-x: auto;
      }

      & table {
        width: 100%;
        max-width: 100%;

        & th,
        & td {
          white-space: normal;
          overflow-wrap: anywhere;
        }
      }

      & pre {
        max-width: 100%;
        overflow-x: auto;
        box-sizing: border-box;
      }

      & img,
      & iframe,
      & [data-inline-vis-frame],
      & [data-inline-vis-document] {
        max-width: 100%;
      }
    }
  }
}
`;

const BUBBLE_VARS = [
  ["--bb-bubble-tint", "tint"],
  ["--bb-bubble-mix-light", "mixLight"],
  ["--bb-bubble-mix-dark", "mixDark"],
  ["--bb-bubble-border-light", "borderLight"],
  ["--bb-bubble-border-dark", "borderDark"],
] as const;

export function applyBubbleAttributes(target: HTMLElement, enabled: boolean, spec: BubbleTintSpec) {
  if (!enabled) {
    target.removeAttribute("data-bb-chat-bubbles");
    target.removeAttribute("data-bb-bubble-kind");
    for (const [prop] of BUBBLE_VARS) target.style.removeProperty(prop);
    return;
  }
  target.setAttribute("data-bb-chat-bubbles", "on");
  target.setAttribute("data-bb-bubble-kind", spec.kind);
  for (const [prop, key] of BUBBLE_VARS) target.style.setProperty(prop, spec[key]);
}

/**
 * Thread-scoped invisible bridge mounted inside the thread composer.
 * Applies role-tinted chat bubble CSS variables to its enclosing
 * [data-thread-window] so split-view threads each get their own bot tint.
 */
export function ChatBubblesBridge() {
  const { scope } = useComposer();
  const { threads } = useSidebarThreads();
  const bubblesQuery = useSharedNullRpcQuery(chatBubblesContract, "getChatBubbles");
  const simpleQuery = useSharedNullRpcQuery(teamContract, "getSimpleMode");
  const rolesQuery = useSharedNullRpcQuery(teamContract, "listRoles");
  const namesQuery = useSharedNullRpcQuery(teamContract, "listTeamNames");
  const lineageQuery = useSharedNullRpcQuery(teamContract, "listLineage");
  const anchorRef = useRef<HTMLSpanElement>(null);

  const threadId = scope.kind === "thread" ? scope.threadId : null;
  const enabled = bubblesQuery.data?.on ?? true;

  const spec = useMemo(() => {
    if (!threadId) return NEUTRAL_TINT;
    return resolveBubbleTint({
      threadId,
      threads,
      chiefThreadId: simpleQuery.data?.chiefThreadId ?? null,
      chiefColor: rolesQuery.data?.find(role => role.isCoordinator)?.color ?? null,
      teamNames: namesQuery.data ?? {},
      roles: rolesQuery.data ?? [],
      lineage: lineageQuery.data ?? EMPTY_LINEAGE,
    });
  }, [threadId, threads, simpleQuery.data?.chiefThreadId, namesQuery.data, rolesQuery.data, lineageQuery.data]);

  useStyleSheet(STYLE_ID, CHAT_BUBBLES_CSS);

  useEffect(() => {
    const target = anchorRef.current?.closest<HTMLElement>("[data-thread-window]");
    if (!target) return;
    applyBubbleAttributes(target, enabled, spec);
    return () => applyBubbleAttributes(target, false, NEUTRAL_TINT);
  }, [enabled, spec]);

  return <span ref={anchorRef} hidden aria-hidden="true" data-chat-bubbles-bridge={threadId ?? ""} />;
}
