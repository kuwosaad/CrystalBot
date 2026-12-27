import {
  experimental_Icon as Icon,
  experimental_useRpcQuery as useRpcQuery,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  type PluginAppBuilder,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AgentAvatar, paletteForAgent } from "../appearance/avatar-motion";
import { useChiefLook } from "../bots/bot-look-app";
import { useBotProfiles } from "../bots/bot-profile-app";
import { useCoordinator } from "../chat/chat-view-app";
import { useHotzTrial } from "../interface/hotz-trial-app";
import { EASE, pressTransformStyle, useMotionLevel, usePanelEnterMotion } from "../appearance/motion";
import { CHIEF_ACTIVITY_PATH } from "../chief/chief-activity-app";
import { workingBranches } from "../chief/quiet-chief-model";
import { AgentProgressBar } from "./progress-bar";
import { useRoleAvatars } from "../bots/role-avatars-app";
import { useChiefColor } from "../bots/role-color-app";
import {
  activeScopeStore,
  formatElapsed,
  resolveCurrentProjectId,
  runningProgressContract,
  selectRunningWork,
  type IdleParent,
  type RunningAgentRow,
  type RunningProgressItem,
} from "./running-progress-contract";
import { dotColors, useLineage, useRoles, useSimpleMode, useTeamNames } from "../interface/simple-mode-app";
import { useHoverPress, useStyleSheet, usePageVisible } from "../interface/ui-shared";

const WIDGET_STYLE_ID = "hotz-running-agents-widget-css";

export const WIDGET_CSS = `
body:not(:has([data-chief-view][data-chief-classic])) [data-widget-chief-actions] { display:none }
[data-running-widget-root] {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 40;
}
[data-running-widget-dock] {
  position: fixed;
  right: max(6px, env(safe-area-inset-right, 0px));
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  flex-direction: row-reverse;
  align-items: center;
  gap: 8px;
  pointer-events: none;
}
[data-running-widget-handle],
[data-running-widget-panel] {
  pointer-events: auto;
  color: var(--foreground);
  background: var(--popover, var(--sidebar));
  border: 1px solid color-mix(in oklab, var(--border) 68%, transparent);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14);
}
[data-running-widget-handle] {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-width: 28px;
  min-height: 44px;
  padding: 7px 5px;
  border-radius: 9999px;
  cursor: pointer;
  flex-shrink: 0;
}
[data-running-widget-panel] {
  width: 272px;
  max-width: calc(100vw - 56px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px));
  max-height: min(62dvh, 420px);
  display: flex;
  flex-direction: column;
  border-radius: 20px;
  overflow: hidden;
}
[data-running-widget-handle]:focus-visible,
[data-running-widget-panel] :is(button, a):focus-visible {
  outline: 2px solid var(--ring, var(--foreground));
  outline-offset: -2px;
}
@media (min-width:768px) and (pointer:fine) {
  body:has([data-app-shell][data-framed]) [data-running-widget-dock] {
    --dock-frame-inset: var(--bb-frame-window-lip);
    right:max(calc(var(--bb-frame-window-lip) + 16px), env(safe-area-inset-right));
  }
  /* Leave room for BB's 32px outline and its 12px inset. */
  body:has([data-thread-rail]:not([inert]) [data-thread-toc]) [data-running-widget-dock] {
    right:max(calc(var(--dock-frame-inset, 0px) + 12px + 32px + 8px), env(safe-area-inset-right));
  }
}
@media (pointer: coarse), (max-width: 640px) {
  [data-running-widget-dock] {
    --dock-right: max(10px, env(safe-area-inset-right, 0px));
    right: var(--dock-right);
    top: auto;
    bottom: var(--hotz-widget-phone-bottom, max(calc(env(safe-area-inset-bottom, 0px) + 176px), 176px));
    transform: none;
    align-items: flex-end;
  }
  [data-running-widget-handle] {
    min-width: 44px;
    min-height: 44px;
    padding: 8px;
  }
  [data-running-widget-panel] {
    width: min(304px, calc(100vw - var(--dock-right) - 10px - env(safe-area-inset-left, 0px)));
    max-height: var(--hotz-widget-phone-max-h, min(42dvh, calc(100dvh - 250px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))));
  }
  /* While Chief's Latest button shows, open above it: its top is up to 80px over the panel's usual bottom edge.
     --room is the space from that edge to BB's header. When it is short, the panel keeps at least 160px instead. */
  body:has([data-chief-document-latest]) [data-running-widget-panel] {
    --room: calc(100dvh - var(--hotz-widget-phone-bottom, 100dvh) - 68px - env(safe-area-inset-top, 0px));
    --lift: clamp(0px, var(--room) - 160px, 88px);
    margin-bottom: var(--lift);
    max-height: min(var(--hotz-widget-phone-max-h, 42dvh), max(160px, var(--room) - var(--lift)));
  }
  [data-running-widget-root][data-cramped] [data-running-widget-panel] {
    display: block;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  [data-running-widget-root][data-cramped] [data-running-widget-body] {
    overflow: visible;
  }
  [data-running-widget-handle][data-open="true"] {
    display: none;
  }
  /* When the mobile sidebar drawer is open, yield completely so every bot row,
     new-chat button and thread-list toggle receives taps without interception. */
  body:has([data-sidebar="panel"][data-state="open"]) [data-running-widget-root],
  body:has([data-sidebar="panel"][data-state="open"]) [data-running-widget-handle],
  body:has([data-sidebar="panel"][data-state="open"]) [data-running-widget-panel] {
    visibility: hidden;
    pointer-events: none !important;
  }
}
/* Phone widths only: a wide touch screen keeps the plain tab and BB's own Latest button. */
@media (max-width: 640px), (max-width: 767px) and (pointer: coarse) {
  [data-running-widget-handle] {
    background: var(--phone-float, var(--popover));
    color: var(--phone-float-ink, var(--foreground));
    border-color: var(--phone-float-edge, var(--border));
  }
  [data-running-widget-handle] svg {
    color: var(--phone-float-ink, var(--muted-foreground));
  }
  /* With no Focus Layout dock to sit beside, keep a slim strip under the page for the closed tab. */
  body:has([data-running-widget-root]):not(:has([data-fl-mode])) [data-sidebar="inset"] {
    box-sizing: border-box;
    padding-bottom: 56px !important; /* Padding, so the page still covers the closed sidebar. BB adds the safe area. */
  }
  body:not(:has([data-fl-mode])) [data-running-widget-state="closed"] [data-running-widget-dock] {
    top: auto;
    bottom: calc(6px + env(safe-area-inset-bottom, 0px));
    transform: none;
  }
  body:not(:has([data-fl-mode])) [data-running-widget-state="closed"] [data-running-widget-handle] {
    flex-direction: row;
    gap: 6px;
    height: 44px;
    padding: 0 14px;
  }
  body:not(:has([data-fl-mode])) [data-running-widget-state="closed"] [data-running-widget-handle] svg {
    rotate: 90deg;
  }
  body:has([role="dialog"][data-state="open"]) [data-running-widget-state="closed"] {
    visibility: hidden;
  }
  /* While you are scrolled up, Latest gets a solid row on top of the footer, so chat text fades out above it
     instead of running under it. It is only painted: nothing moves when it comes and goes.
     In threads BB hides its button at the end instead of removing it, and marks the messages data-scroll-attached. */
  :not([data-scroll-attached]) + [data-scroll-footer]:has(button[aria-label="Scroll to latest event"]) > div > [data-overflow-fade="above"],
  [data-chief-view]:has(> [data-chief-document-latest])::before {
    --row: rgb(from var(--wallpaper-surface-strong, var(--background)) r g b / 1);
    top: auto !important;
    height: 100px !important;
    background: linear-gradient(transparent, var(--row) 40px) !important;
  }
  :not([data-scroll-attached]) + [data-scroll-footer]:has(button[aria-label="Scroll to latest event"]) > div > [data-overflow-fade="above"] {
    bottom: 100%;
  }
  [data-chief-view]:has(> [data-chief-document-latest])::before {
    content: "";
    position: absolute;
    inset-inline: 0;
    bottom: calc(var(--chief-latest-row, 8rem) - 4px);
    height: 92px !important;
    z-index: 9;
    pointer-events: none;
  }
  [data-chief-view]:has(> [data-chief-document-latest]) .chief-document-chat > [data-thread-window] > .sticky [data-overflow-fade="above"] {
    visibility: hidden; /* The row has its own fade. This one would paint over the button. */
  }
  [data-chief-view] > [data-chief-document-latest] {
    bottom: var(--chief-latest-row, 8rem);
  }
  /* Links hidden behind the row must not open. Both shields live inside the scroller, so a swipe on the row still
     scrolls the chat, and below the button. The top of the fade stays tappable, where text is still readable. */
  :not([data-scroll-attached]) + [data-scroll-footer]:has(button[aria-label="Scroll to latest event"]) > div > [data-overflow-fade="above"]::after {
    content: "";
    position: absolute;
    inset: 28px 0 0;
    pointer-events: auto;
  }
  [data-chief-view]:has(> [data-chief-document-latest]) .chief-document-chat > [data-thread-window]::after {
    content: "";
    position: sticky;
    bottom: calc(var(--chief-latest-row, 8rem) - 4px);
    z-index: 9;
    flex: none;
    height: 64px;
    margin-top: -64px; /* Takes no room, so the chat does not move. */
  }
  /* BB's own Latest button is a small centred arrow. Give it the size, place and look of Chief's. */
  [data-scroll-footer] div:has(> button[aria-label="Scroll to latest event"]) {
    justify-content: flex-start;
  }
  [data-scroll-footer] button[aria-label="Scroll to latest event"] {
    width: auto;
    height: 44px;
    margin-top: -68px; /* 12px above the message box, like Chief's. */
    padding: 0.5rem 0.9rem;
    gap: 4px;
    background: var(--phone-float, var(--popover)) !important;
    color: var(--phone-float-ink, var(--foreground)) !important;
    border: 1px solid var(--phone-float-edge, var(--border)) !important;
    box-shadow: 0 2px 8px #0003 !important;
  }
  [data-scroll-footer] button[aria-label="Scroll to latest event"]::after {
    content: "Latest";
  }
}
[data-running-widget-body] {
  --branch: color-mix(in oklab, var(--foreground) 24%, transparent);
}
[data-working-depth], [data-running-widget-row], [data-running-context] {
  position: relative;
}
[data-running-widget-row], [data-running-context] {
  display: flex;
  gap: 9px;
  min-height: 44px;
  padding: 9px 8px;
  font-size: .875rem;
  line-height: max(22px, 1.25em);
}
[data-running-context] [data-avatar-mood] { opacity: .55; }
[data-running-tile] {
  background: color-mix(in oklab, var(--foreground) 6%, transparent);
  border-radius: 16px;
  padding: 4px;
}
[data-running-tile] + [data-running-tile] { margin-block-start: 8px; }
[data-running-widget-detail] {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}
[data-running-context] [data-running-meta] { overflow-wrap: anywhere; }
[data-running-meta] {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px 7px;
  font-size: .75rem;
  line-height: 1.45;
}
[data-running-meta] [data-agent-progress-count] {
  font-size: inherit;
}
[data-running-widget-elapsed] {
  margin-inline-start: auto;
}
/* The trunk follows the parent's avatar through each sibling's whole subtree. */
[data-working-depth] > button:has(+ ul)::after,
[data-running-branches] > li::before,
[data-running-branches] > li:not(:last-child)::after {
  content: "";
  position: absolute;
  pointer-events: none;
  inset-inline-start: 19px;
  top: 0;
  bottom: 0;
  border-inline-start: 1.5px solid var(--branch);
}
[data-working-depth] > button:has(+ ul)::after {
  top: 34px;
}
[data-running-branches] > li {
  padding-inline-start: 24px;
}
[data-running-branches] > li::before {
  width: 11px;
  height: 20px;
  border-bottom: 1.5px solid var(--branch);
  border-end-start-radius: 10px;
}
/* Keep deep chains readable while preserving the nested lists. */
[data-working-depth="3"] [data-running-branches] > li {
  padding-inline-start: 0;
}
[data-working-depth="3"] [data-running-branches] > li::before,
[data-working-depth="3"] [data-running-branches] > li::after,
[data-working-depth="3"] :has(+ ul)::after {
  display: none;
}
@media (forced-colors: active) {
  [data-running-widget-body] { --branch: CanvasText; }
  [data-running-tile] { border: 1px solid CanvasText; }
}
@supports (backdrop-filter: blur(1px)) {
  @media (prefers-reduced-transparency: no-preference) and (not ((pointer: coarse) and (width < 768px))) and (forced-colors: none) {
    [data-running-widget-handle],
    [data-running-widget-panel] {
      background: color-mix(in srgb, var(--background) 78%, transparent);
      backdrop-filter: blur(18px) saturate(135%);
      -webkit-backdrop-filter: blur(18px) saturate(135%);
      border-color: color-mix(in oklab, var(--foreground) 11%, transparent);
      box-shadow:
        inset 0 0.5px 0 rgba(255, 255, 255, 0.65),
        inset 0 0 0 0.5px color-mix(in oklab, var(--foreground) 8%, transparent),
        0 10px 28px rgba(0, 0, 0, 0.11);
    }
    html.dark [data-running-widget-handle],
    html.dark [data-running-widget-panel] {
      background: color-mix(in srgb, color-mix(in srgb, var(--sidebar) 30%, black) 68%, transparent);
      backdrop-filter: blur(18px) saturate(130%);
      -webkit-backdrop-filter: blur(18px) saturate(130%);
      border-color: rgba(255, 255, 255, 0.10);
      box-shadow:
        inset 0 0.5px 0 rgba(255, 255, 255, 0.14),
        inset 0 0 0 0.5px rgba(255, 255, 255, 0.06),
        0 12px 32px rgba(0, 0, 0, 0.34);
    }
  }
}
@media (forced-colors: active) {
  [data-running-widget-handle],
  [data-running-widget-panel] {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    box-shadow: none;
  }
}
`;

const EMPTY_PROGRESS_MAP = new Map<string, RunningProgressItem>();

export function useRunningProgressMap(projectId: string | null) {
  const query = useRpcQuery({
    contract: runningProgressContract,
    method: "snapshot",
    input: { projectId: projectId ?? "" },
    enabled: projectId !== null,
  });
  const byId = useMemo(() => {
    if (!projectId || !query.data) return EMPTY_PROGRESS_MAP;
    const map = new Map<string, RunningProgressItem>();
    for (const item of query.data.items) {
      map.set(item.threadId, item);
    }
    return map;
  }, [projectId, query.data]);
  return {
    byId,
    refetch: query.refetch,
    idleParentIds: query.data?.idleParentIds,
    observedAt: projectId ? (query.data?.observedAt ?? null) : null,
    loaded: projectId !== null && query.data !== undefined,
    failed: projectId !== null && query.error != null,
  };
}

type WidgetRow = RunningAgentRow | IdleParent;

interface RunningAgentsPanelProps {
  idleParents: ReadonlyMap<string, IdleParent>;
  panelId: string;
  loading: boolean;
  failed: boolean;
  rows: readonly RunningAgentRow[];
  now: number;
  onClose: () => void;
  onRowOpen: (threadId: string) => void;
  avatarFor: ReturnType<typeof useRoleAvatars>["avatarFor"];
}

function RunningAgentsPanel({
  panelId,
  loading,
  failed,
  rows,
  idleParents,
  now,
  onClose,
  onRowOpen,
  avatarFor,
}: RunningAgentsPanelProps) {
  const { threads } = useSidebarThreads();
  const { lineage } = useLineage();
  const byId = useMemo(() => new Map(threads.map(thread => [thread.id, thread])), [threads]);
  const { chiefThreadId } = useSimpleMode();
  const { names } = useTeamNames();
  const chiefColor = useChiefColor();
  const chiefLook = useChiefLook();
  const parentOf = (id: string) => byId.get(id)?.parentThreadId ?? lineage.edges[id];
  const panelAnimRef = usePanelEnterMotion<HTMLElement>({ from: "right" });
  const closeRef = useRef<HTMLButtonElement>(null);
  const runningCount = rows.length;
  const navigate = useBbNavigate();

  // Visit roots in the order of their first working job. Stop at the first
  // missing parent, even if a more distant ancestor is visible elsewhere.
  const nodes = new Map<string, WidgetRow>();
  const parents = new Map<string, string>();
  const active = new Map(rows.map(row => [row.threadId, row]));
  for (const job of rows) {
    let current: WidgetRow = job;
    const seen = new Set<string>();
    while (seen.size < 64 && !nodes.has(current.threadId)) {
      const id = current.threadId;
      nodes.set(id, current);
      seen.add(id);
      if (id === chiefThreadId || names[id]?.toLowerCase() === "chief") break;
      const parent = parentOf(id);
      if (!parent || seen.has(parent)) break;
      const next: WidgetRow | undefined = active.get(parent) ?? idleParents.get(parent);
      if (!next) break;
      parents.set(id, parent);
      current = next;
    }
  }
  const { roots, children } = workingBranches([...nodes.values()], id => parents.get(id));

  function renderBranch(chat: WidgetRow, depth: number): ReactNode {
    const { threadId, isChief: lead, agentKey: key, label, jobTitle: title } = chat;
    const row = "progress" in chat ? chat : null;
    const custom = avatarFor(key);
    const color = lead ? chiefColor : chat.role?.color;
    const look = lead ? chiefLook : chat.role;
    const elapsed = row && formatElapsed(row.runStartedAt, now);
    const helpers = children.get(threadId);
    const direct = helpers?.filter(child => "progress" in child).length ?? 0;
    const avatar = (
      <AgentAvatar
        name={key}
        dot={row ? { color: dotColors.running, label: "Working", tone: "running" } : { color: dotColors.idle, label: "Idle", tone: "idle" }}
        lead={lead}
        size={22}
        color={color}
        shape={look?.shape}
        eyes={look?.eyes}
        eyeColor={look?.eyeColor}
        avatar={custom?.dataUrl}
        avatarStill={custom?.stillDataUrl}
      />
    );
    return (
      <li key={threadId} data-working-depth={depth} data-running-tile={depth === 0 ? "" : undefined}>
        <button
          type="button"
          data-running-widget-row={row ? threadId : undefined}
          data-running-context={row ? undefined : threadId}
          onClick={() => onRowOpen(threadId)}
          className="w-full rounded-xl text-left hover:bg-foreground/[0.06] active:bg-foreground/[0.09] outline-none"
        >
          {avatar}
          <div className="min-w-0 flex-1">
            <div data-running-widget-detail="" title={title || label}>{title || label}</div>
            {row ? (
              <div data-running-meta="" className="text-muted-foreground tabular-nums">
                {title && <span className="truncate max-w-[40%]">{label}</span>}
                <AgentProgressBar
                  widget
                  showCount
                  progress={row.progress}
                  accentColor={paletteForAgent(key, lead, color).mid}
                  ariaLabel={`${label}${title ? ` ${title}` : ""} progress`}
                />
                <span data-running-widget-elapsed="" className="whitespace-nowrap"
                  aria-label={row.runStartedAt === null ? "Elapsed time unavailable" : `Running for ${elapsed}`}>
                  {elapsed}
                </span>
              </div>
            ) : (
              <div data-running-meta="" className="text-muted-foreground">
                {label} · {direct ? `${direct} helper${direct === 1 ? "" : "s"} working` : "Helper working"}
              </div>
            )}
          </div>
        </button>
        {helpers && <ul data-running-branches="">{helpers.map(child => renderBranch(child, depth + 1))}</ul>}
      </li>
    );
  }

  // Move keyboard focus into the panel on open so Tab order and Escape work even when the handle is hidden on narrow/coarse viewports.
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => closeRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, []);

  return (
    <aside
      ref={panelAnimRef}
      id={panelId}
      role="region"
      aria-label="Running bots"
      data-running-widget-panel=""
    >
      <div className="flex items-center justify-between gap-2 pl-4 pr-2 pt-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[15px] font-semibold tracking-[-0.01em] truncate">
            Running
          </span>
          {!loading && !failed && (
            <span
              data-running-widget-badge=""
              className="text-[14px] tabular-nums text-muted-foreground"
            >
              {runningCount}
            </span>
          )}
        </div>
        <button
          ref={closeRef}
          type="button"
          aria-label="Close running bots"
          onClick={onClose}
          className="inline-flex size-11 sm:size-7 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground outline-none"
        >
          <Icon name="X" className="size-3.5" aria-hidden />
        </button>
      </div>

      <div className="overflow-y-auto px-2 pb-2" data-running-widget-body="">
        {loading ? (
          <p data-running-widget-status="loading" className="px-2 py-5 text-center text-[12px] text-muted-foreground">
            Checking running bots…
          </p>
        ) : failed ? (
          <p data-running-widget-status="error" className="px-2 py-5 text-center text-[12px] text-muted-foreground">
            Couldn’t check running bots.
          </p>
        ) : rows.length === 0 ? (
          <p data-running-widget-status="empty" className="px-2 py-5 text-center text-[12px] text-muted-foreground">
            No bots running right now.
          </p>
        ) : (
          <ul aria-label="Running bots list">
            {roots.map(root => renderBranch(root, 0))}
          </ul>
        )}
      </div>
      <div data-widget-chief-actions="" className="flex justify-between gap-2 border-t border-border/50 p-1">
        <button type="button" onClick={() => { onClose(); navigate.toPluginPanel(CHIEF_ACTIVITY_PATH); }} className="flex w-full items-center justify-between min-h-11 rounded-xl px-2 text-[13px] hover:bg-foreground/5">
          All activity
          <Icon name="ChevronRight" className="size-3.5 text-muted-foreground" aria-hidden />
        </button>
      </div>
    </aside>
  );
}

/** The live list of running bots and its clock. */
export function useRunningAgentRows({ enabled, ticking }: { enabled: boolean; ticking: boolean }) {
  const simple = useSimpleMode();
  const [now, setNow] = useState(() => Date.now());
  const threadsState = useSidebarThreads();
  const roles = useRoles();
  const teamNames = useTeamNames();
  const lineage = useLineage();
  const coordinator = useCoordinator();
  const { displayName } = useBotProfiles();
  const scope = useSyncExternalStore(activeScopeStore.subscribe, activeScopeStore.get, activeScopeStore.get);

  const pathname = typeof window !== "undefined" ? window.location.pathname : "/";
  const currentProjectId = useMemo(
    () => resolveCurrentProjectId(scope, threadsState.threads, simple.chiefThreadId, pathname),
    [scope, threadsState.threads, simple.chiefThreadId, pathname],
  );
  const progressState = useRunningProgressMap(enabled ? currentProjectId : null);

  const earlierChiefIds = useMemo(
    () => new Set(coordinator.earlier.map((entry) => entry.threadId).filter((id) => id !== simple.chiefThreadId)),
    [coordinator.earlier, simple.chiefThreadId],
  );

  const failed =
    threadsState.status === "error" ||
    roles.stale ||
    teamNames.stale ||
    lineage.stale ||
    progressState.failed;

  const loading =
    !failed &&
    (threadsState.status === "loading" ||
      !roles.loaded ||
      !teamNames.loaded ||
      !lineage.loaded ||
      (currentProjectId !== null && !progressState.loaded));

  const { rows, idleParents } = useMemo(() => {
    // Fail closed while loading, errored, or when project scope is unknown.
    if (!enabled || failed || loading || !currentProjectId) return { rows: [], idleParents: new Map<string, IdleParent>() };
    return selectRunningWork({
      idleParentIds: progressState.idleParentIds,
      threads: threadsState.threads,
      roles: roles.records,
      teamNames: teamNames.names,
      lineage: lineage.lineage,
      chiefThreadId: simple.chiefThreadId,
      earlierChiefIds,
      currentProjectId,
      serverProgress: progressState.byId,
      displayName,
      now,
    });
  }, [
    enabled,
    failed,
    loading,
    currentProjectId,
    threadsState.threads,
    roles.records,
    teamNames.names,
    lineage.lineage,
    simple.chiefThreadId,
    earlierChiefIds,
    progressState.byId,
    progressState.idleParentIds,
    displayName,
    now,
  ]);

  const hasTimedRow = rows.some((row) => row.runStartedAt !== null);

  // Refresh clock whenever a fresh snapshot arrives or ticking starts (keeps closed-handle stale filter accurate).
  useEffect(() => {
    setNow(Date.now());
  }, [progressState.observedAt, ticking]);

  // Local 1s display clock ONLY while ticking with at least one timed row; zero network polling.
  useEffect(() => {
    if (!enabled || !ticking || !hasTimedRow) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [enabled, ticking, hasTimedRow]);

  return { rows, idleParents, loading, failed, now, refetch: progressState.refetch };
}

/**
 * Right-edge collapsible live running-agent widget for Simple mode.
 * Displays only authorized running bots in the active project, with elapsed
 * current-run time and a slim rounded progress bar.
 */
export function RunningAgentsWidget() {
  const simple = useSimpleMode();
  const trial = useHotzTrial();
  const inSimple = (simple.loaded && simple.mode === "simple") || trial;

  return inSimple ? <Widget /> : null;
}

export function onOutside(root: HTMLElement, close: () => void) {
  const leave = (event: Event) => { if (event.target instanceof Node && !root.contains(event.target)) close(); };
  document.addEventListener("pointerdown", leave, true);
  document.addEventListener("focusin", leave);
  return () => {
    document.removeEventListener("pointerdown", leave, true);
    document.removeEventListener("focusin", leave);
  };
}

function Widget() {
  useStyleSheet(WIDGET_STYLE_ID, WIDGET_CSS);
  const visible = usePageVisible();
  const { avatarFor } = useRoleAvatars();

  const [open, setOpen] = useState(false);
  const [phoneLayout, setPhoneLayout] = useState<{ bottomPx: number; maxHeightPx: number; cramped: boolean } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const motion = useMotionLevel();
  const navigate = useBbNavigate();
  const { rows, idleParents, loading, failed, now } = useRunningAgentRows({ enabled: visible, ticking: open });

  // Same widths as the phone styles above. Wide touch screens keep their first measurement.
  const openOnPhone = open && (window.innerWidth <= 640 || (window.innerWidth < 768 && !!window.matchMedia?.("(pointer: coarse)").matches));
  // Measure actual composer & header bounds + visualViewport on narrow/coarse viewports
  // so neither the handle nor the open panel overlaps the composer (single-line, multiline, or keyboard-open).
  useEffect(() => {
    if (!visible) return;
    const coarse = window.matchMedia?.("(pointer: coarse)");
    let previousHeight: number | null = null;
    const selector = "[data-app-composer], [data-composer-box], [data-follow-up-composer], form[data-promptbox], textarea";
    let mobile = false;
    let composers: Element[] = [];
    const measure = () => {
      if (!mobile) return;
      const layoutHeight = window.innerHeight;
      const vv = window.visualViewport;
      const visibleBottom = vv ? vv.offsetTop + vv.height : layoutHeight;
      const header = document.querySelector("header");
      const headerRect = header?.getBoundingClientRect();
      const headerBottom = headerRect && headerRect.height > 0 ? Math.max(0, headerRect.bottom) : 56;

      // Measure the topmost visible edge across the host composer wrappers so neither
      // handle nor open panel ever touches the composer border, shadow, or editor.
      let composerTop = visibleBottom;
      for (const node of composers) {
        const rect = node.getBoundingClientRect();
        if (rect.height > 0 && rect.top > headerBottom && rect.top < composerTop) {
          composerTop = rect.top;
        }
      }
      const safeFloor = Math.min(composerTop, visibleBottom);

      const clearanceGap = 24;
      const bottomPx = Math.max(24, Math.ceil(layoutHeight - safeFloor + clearanceGap));
      const availableHeight = Math.floor(safeFloor - headerBottom - clearanceGap - 12);
      const cramped = availableHeight < 136;
      const maxHeightPx = Math.max(44, Math.min(availableHeight, 340));
      if (cramped && previousHeight !== null && availableHeight < previousHeight) setOpen(false);
      previousHeight = availableHeight;

      setPhoneLayout((prev) =>
        prev && prev.bottomPx === bottomPx && prev.maxHeightPx === maxHeightPx &&
        prev.cramped === cramped
          ? prev
          : { bottomPx, maxHeightPx, cramped },
      );
    };

    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    const refresh = () => {
      composers = Array.from(document.querySelectorAll(selector));
      ro?.disconnect();
      for (const node of composers) ro?.observe(node);
      measure();
    };
    const targets = selector + ", header";
    const relevant = (node: Node) => node instanceof Element && (node.matches(targets) || node.querySelector(targets));
    const mo = new MutationObserver(records => {
      if (records.some(r => r.type === "attributes" && (r.target as Element).matches('[data-sidebar="panel"][data-state="open"]'))) setOpen(false);
      if (records.some(r => Array.from(r.addedNodes).some(relevant) || Array.from(r.removedNodes).some(relevant))) refresh();
    });
    const resize = () => {
      const next = window.innerWidth <= 640 || !!coarse?.matches;
      if (mobile === next) return measure();
      mobile = next;
      if (mobile) {
        mo.observe(document.body, { childList: true, subtree: true, attributeFilter: ["data-state"] });
        refresh();
      } else {
        mo.disconnect();
        ro?.disconnect();
        previousHeight = null;
        setPhoneLayout(null);
      }
    };
    resize();
    coarse?.addEventListener?.("change", resize);
    window.addEventListener("resize", resize);
    window.visualViewport?.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("scroll", measure);
    return () => {
      ro?.disconnect();
      mo.disconnect();
      coarse?.removeEventListener?.("change", resize);
      window.removeEventListener("resize", resize);
      window.visualViewport?.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("scroll", measure);
    };
    // Phones measure again on open: the message box may have moved without changing size.
  }, [visible, openOnPhone]);

  // Escape closes the widget only when focus/target is inside the widget root and not already handled.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (!(event.target instanceof Node) || !rootRef.current?.contains(event.target)) return;
      event.preventDefault();
      setOpen(false);
      window.requestAnimationFrame(() => handleRef.current?.focus());
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  // On phones the panel is a popover: touching or focusing anything outside it closes it. Focus stays where the user put it.
  const phone = phoneLayout !== null;
  useEffect(() => {
    if (open && phone && rootRef.current) return onOutside(rootRef.current, () => setOpen(false));
  }, [open, phone]);

  const handlePress = useHoverPress();


  const runningCount = rows.length;
  const dotColor = failed ? dotColors.needsYou : runningCount > 0 ? dotColors.running : dotColors.idle;
  const handleLabel = open
    ? "Hide running bots"
    : runningCount > 0
      ? `Show running bots, ${runningCount} running`
      : "Show running bots";

  const handleClose = () => {
    setOpen(false);
    window.requestAnimationFrame(() => handleRef.current?.focus());
  };

  const handleRowOpen = (threadId: string) => {
    setOpen(false);
    navigate.toThread(threadId);
  };

  const rootStyle = phoneLayout
    ? {
        ["--hotz-widget-phone-bottom" as string]: `${phoneLayout.bottomPx}px`,
        ["--hotz-widget-phone-max-h" as string]: `${phoneLayout.maxHeightPx}px`,
      }
    : undefined;

  return (
    <div ref={rootRef} style={rootStyle} data-running-widget-root="" data-running-widget-state={open ? "open" : "closed"} data-cramped={phoneLayout?.cramped ? "" : undefined}>
      <div data-running-widget-dock="">
        <button
          ref={handleRef}
          type="button"
          data-running-widget-handle=""
          data-open={open ? "true" : "false"}
          data-running-count={runningCount}
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={handleLabel}
          onClick={() => { if (!phoneLayout || !document.querySelector('[data-sidebar="panel"][data-state="open"]')) setOpen(prev => !prev); }}
          {...handlePress.bind}
          style={pressTransformStyle(handlePress.pressed, motion, `opacity 160ms ${EASE}`)}
        >
          <span
            aria-hidden="true"
            className="size-2 rounded-full shrink-0"
            style={{ backgroundColor: dotColor }}
          />
          {runningCount > 0 && (
            <span className="text-[11px] font-medium leading-none tabular-nums">
              {runningCount}
            </span>
          )}
          <Icon
            name={open ? "ChevronRight" : "ChevronLeft"}
            className="size-3.5 text-muted-foreground"
            aria-hidden
          />
        </button>

        {open && (
          <RunningAgentsPanel
            avatarFor={avatarFor}
            panelId={panelId}
            loading={loading}
            failed={failed}
            rows={rows}
            idleParents={idleParents}
            now={now}
            onClose={handleClose}
            onRowOpen={handleRowOpen}
          />
        )}
      </div>
    </div>
  );
}

export function registerRunningAgentsWidget(app: PluginAppBuilder) {
  app.slots.experimental_appOverlay({
    id: "running-agents-widget",
    component: RunningAgentsWidget,
  });
}
