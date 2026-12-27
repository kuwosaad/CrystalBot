import { DeleteBot } from "../bots/delete-bot-app";
import { hasSavedQuestion, waitingForInput } from "../decisions/live-asks";
import { resolveTeamPlacements } from "./ui-shared";
import { useBotProfiles } from "../bots/bot-profile-app";
import { PearlChief, isDefaultChief, useHotzTrial } from "./hotz-trial-app";
import { useChiefLook } from "../bots/bot-look-app";
import { experimental_useSidebarThreads as useSidebarThreads, experimental_usePluginId as usePluginId, experimental_useRpcMutation as useRpcMutation, experimental_useRpcQuery as useRpcQuery, useBbNavigate, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { ChildDetails } from "../team/parent-board";
import { childKey, lineFor, useChildDetails } from "../team/parent-board-app";
import { ActivityAvatar } from "../activity/activity-avatar";
import { useRoleAvatars } from "../bots/role-avatars-app";
import { CHIEF_VIEW_PATH, ROLE_SWITCH_VIEW_PATH, conversationRootFor, onChiefView, useCoordinator, useOpenChat, useRoleContinuationsQuery } from "../chat/chat-view-app";
import { CHIEF_PAGE, onAgentPage, rememberPeekFrom } from "../bots/role-page-nav";
import { useBotOpen } from "../bots/bot-home-app";
import { BotThreadList, useWorkingParents } from "../bots/bot-thread-list";
import { useChiefColor } from "../bots/role-color-app";
import { WorkingRing } from "../appearance/working-ring";
import { EASE, pressTransformStyle, useMotionLevel } from "../appearance/motion";
import { useSharedNullRpcQuery } from "./shared-rpc-query";
import { EMPTY_LINEAGE, type Lineage } from "../team/team-lineage";
import { isUntouchedStarter, starterRoles, TEAM_NAME_MAX, roleIdentity, type RoleRecord, deriveRoster, eligibleBotThreads, isFreshUnread, isUnreadFailure, latestBotReadAt, teamContract, threadNeedsAction, type RoleEyes, type RoleShape, type Roster } from "../team/team";
import { isFailed, isRunning } from "../chat/thread-groups";
import { reviewDisplay } from "../workflows/review-contract";
import { createExternalStore, plainClick, useHoverPress } from "./ui-shared";

export function useRoleContinuations(threads: readonly PluginSidebarThread[]) {
  const { data: continuations } = useRoleContinuationsQuery();
  return useMemo(() => {
    if (!continuations) return threads;
    const visible = new Set(threads.filter((thread) => !thread.isHidden && !thread.isArchived).map((thread) => thread.id));
    const replacements = new Map(Object.entries(continuations).filter(([oldId, latestId]) => oldId !== latestId && visible.has(latestId)));
    if (!replacements.size) return threads;
    return threads.map((thread) => {
      const parent = thread.parentThreadId && replacements.get(thread.parentThreadId);
      return { ...thread, isHidden: thread.isHidden || replacements.has(thread.id), parentThreadId: parent && parent !== thread.id ? parent : thread.parentThreadId };
    });
  }, [threads, continuations]);
}

const EXPAND_MS = 200;
const COLLAPSE_MS = 140;
const BADGE_NEEDS_YOU_BG = "#b45309";

// Keep reading the coordinator from the existing record. Old layout choices are inert.
export function useSimpleMode() {
  const query = useSharedNullRpcQuery(teamContract, "getSimpleMode");
  return {
    loaded: query.data !== undefined,
    mode: "simple" as const,
    chiefThreadId: query.data?.chiefThreadId ?? null,
  };
}

export function useRoles() {
  const { data, error } = useSharedNullRpcQuery(teamContract, "listRoles");
  return useMemo(() => {
    const records = data?.filter(role => !role.profileOnly) ?? starterRoles;
    // A profile can start a Chief conversation without becoming an assignable helper.
    const chiefProfile = data?.find(role => role.profileOnly && role.isCoordinator);
    return { records, chiefProfile, names: records.map((role) => role.name), loaded: data !== undefined, stale: error != null };
  }, [data, error]);
}

export function useLineage() {
  const query = useSharedNullRpcQuery(teamContract, "listLineage");
  const lineage = useMemo<Lineage>(() => query.data ?? EMPTY_LINEAGE, [query.data]);
  return { lineage, loaded: query.data !== undefined, failed: query.data === undefined && query.error != null, stale: query.error != null };
}

export function useTeamNames() {
  const query = useSharedNullRpcQuery(teamContract, "listTeamNames");
  const mutation = useRpcMutation({
    contract: teamContract, method: "setTeamName",
    optimistic({ threadId, name }, cache) {
      cache.update("listTeamNames", null, (current) => {
        const next = { ...current };
        if (name === null) delete next[threadId];
        else next[threadId] = name.trim();
        return next;
      });
    },
  });
  const names = useMemo(() => query.data ?? {}, [query.data]);
  return { names, loaded: query.data !== undefined, failed: query.data === undefined && query.error != null, stale: query.error != null, setName: (threadId: string, name: string | null) => mutation.mutate({ threadId, name }) };
}

const teamNameEditStore = createExternalStore<string | null>(null);
export const requestTeamNameEdit = (threadId: string | null) => teamNameEditStore.set(threadId);

export const dotColors = { needsYou: "#e08a00", running: "#22a06b", result: "#1084fe", idle: "#9ca3af" } as const;
export type Dot = { color: string; label: string; tone: "needsYou" | "running" | "result" | "idle" };
const makeDot = (tone: Dot["tone"], label: string): Dot => ({ color: dotColors[tone], label, tone });
const freeDot = makeDot("idle", "Free");

/**
 * `detailsLoading` is given by callers that fetch the thread's details: until they arrive (or if
 * they can't be read) a finished-looking turn may still be a code job in review, so it says so
 * instead of "New result". Without it, the thread's own state is all there is.
 */
export function dotFor(thread: PluginSidebarThread, details: ChildDetails | undefined, detailsLoading?: boolean): Dot {
  if (waitingForInput(thread)) return makeDot("needsYou", "Needs you");
  if (thread.queuedWork === "failed") return makeDot("idle", "Send failed");
  if (thread.runtimeStatus === "waiting-for-host") return makeDot("idle", "Machine offline");
  if (isRunning(thread)) return makeDot("running", "Working");
  if (isFailed(thread)) return makeDot("idle", "Stopped");
  // A code job's turn ending isn't its result: say where review stands until it clears.
  const review = reviewDisplay(details?.reviewStage);
  if (review) return makeDot("result", review.tone === "review" ? "In review" : review.tone === "reviewChanges" ? "Review found issues" : "Review blocked");
  if (!thread.isUnread) return freeDot;
  if (details?.verification === "local") return makeDot("result", "Built, not live yet");
  if (!details && detailsLoading !== undefined) return makeDot("result", detailsLoading ? "Loading status…" : "Status unavailable");
  return makeDot("result", "New result");
}

/** The bot's finished chats that still have something new for the user. */
export function freshResults(threads: readonly PluginSidebarThread[], lastTurnTimes?: Readonly<Record<string, number>>, continuations?: Readonly<Record<string, string>>) {
  const lastRead = latestBotReadAt(threads);
  // Superseded segments are judged against the whole set, before a running or read successor drops out.
  return eligibleBotThreads(threads, continuations).filter((thread) => !isRunning(thread) && !threadNeedsAction(thread) && isFreshUnread(thread, lastRead, lastTurnTimes));
}

export function botDot(
  threads: readonly PluginSidebarThread[],
  details: ChildDetails | undefined,
  detailsLoading?: boolean,
  lastTurnTimes?: Readonly<Record<string, number>>,
  continuations?: Readonly<Record<string, string>>,
): Dot {
  const [current] = threads;
  if (!current) return freeDot;
  const fresh = freshResults(threads, lastTurnTimes, continuations);

  // 1. Genuine actionable states across any of the bot's threads.
  if (threads.some(waitingForInput)) {
    return makeDot("needsYou", "Needs you");
  }
  if (threads.some((thread) => thread.queuedWork === "failed")) {
    return makeDot("idle", "Send failed");
  }
  if (threads.some(isUnreadFailure)) return makeDot("idle", "Stopped");
  if (threads.some((thread) => thread.runtimeStatus === "waiting-for-host")) {
    return makeDot("idle", "Machine offline");
  }

  // 2. Active work in progress wins over review, results, and already-read stopped threads.
  if (isRunning(current) || threads.some(isRunning)) return makeDot("running", "Working");

  // 3. Review, verification, and fresh unread results (already-read / superseded stopped threads stay quiet).
  const review = reviewDisplay(details?.reviewStage);
  if (review) return makeDot("result", review.tone === "review" ? "In review" : review.tone === "reviewChanges" ? "Review found issues" : "Review blocked");
  if (fresh.includes(current)) {
    if (details?.verification === "local") return makeDot("result", "Built, not live yet");
    if (!details && detailsLoading !== undefined) return makeDot("result", detailsLoading ? "Loading status…" : "Status unavailable");
    return makeDot("result", "New result");
  }
  return fresh.length ? makeDot("result", "New result") : freeDot;
}

export type RoleLook = { eyeColor?: string | null; shape?: RoleShape | null; eyes: RoleEyes | null; color: string | null };
const trailingDotFor = (dot: Dot) => (dot.tone === "needsYou" ? dotColors.needsYou : dot.tone === "result" ? dotColors.result : null);

function StatusRing({ large }: { large: boolean }) {
  return <span data-dot="running" className={`absolute -right-0.5 -bottom-0.5 rounded-full bg-sidebar ${large ? "p-0.5" : "p-px"}`}><WorkingRing className={large ? "size-3" : "size-2.5"} /></span>;
}

const PHONE = "(max-width: 767px)";
function subscribeToPhone(update: () => void) {
  const query = window.matchMedia?.(PHONE);
  query?.addEventListener("change", update);
  return () => query?.removeEventListener("change", update);
}
const isPhone = () => window.matchMedia?.(PHONE).matches ?? false;

function Avatar({ thread, name, dot, working, lead, hovered, pressed, size = 36, look }: { thread?: PluginSidebarThread; name: string; dot: Dot; working?: boolean; lead?: boolean; hovered?: boolean; pressed?: boolean; size?: number; look?: RoleLook }) {
  const trial = useHotzTrial();
  const custom = useRoleAvatars().avatarFor(name);
  // Drawn faces repaint on every frame and make the phone drawer scroll badly.
  const phone = useSyncExternalStore(subscribeToPhone, isPhone, () => false);
  if (trial && isDefaultChief(lead, custom, look)) return <PearlChief size={size} mood={dot.tone} />;
  return (
    <ActivityAvatar thread={thread} name={name} dot={dot} still={phone} lead={lead} hovered={hovered} pressed={pressed} size={size} eyeColor={look?.eyeColor} shape={look?.shape ?? null} eyes={look?.eyes ?? null} color={look?.color ?? null} avatar={custom?.dataUrl ?? null} avatarStill={custom?.stillDataUrl ?? null}>
      {(working || dot.tone === "running") && <StatusRing large={size >= 40} />}
    </ActivityAvatar>
  );
}

function CountBadge({ count }: { count: number }) {
  const motion = useMotionLevel();
  const ref = useRef<HTMLSpanElement>(null);
  const previous = useRef(count);
  useEffect(() => {
    let animation: Animation | undefined;
    if (count > previous.current && motion === "full") {
      animation = ref.current?.animate?.([{ transform: "scale(.6)" }, { transform: "scale(1.12)", offset: 0.6 }, { transform: "scale(1)" }], { duration: 240, easing: EASE });
    }
    previous.current = count;
    return () => animation?.cancel?.();
  }, [count, motion]);
  return <span ref={ref} className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums text-white" style={{ backgroundColor: BADGE_NEEDS_YOU_BG }} aria-hidden>{count}</span>;
}

function Collapsible({ id, open, children }: { id?: string; open: boolean; children: ReactNode }) {
  const motion = useMotionLevel();
  const [mounted, setMounted] = useState(open);
  const [visualOpen, setVisualOpen] = useState(open);
  const fadeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (motion !== "full") {
      setMounted(open);
      setVisualOpen(open);
      return;
    }
    if (open) {
      setMounted(true);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => setVisualOpen(true));
      });
      return () => { window.cancelAnimationFrame(raf1); window.cancelAnimationFrame(raf2); };
    }
    setVisualOpen(false);
    const timer = window.setTimeout(() => setMounted(false), COLLAPSE_MS + 30);
    return () => window.clearTimeout(timer);
  }, [open, motion]);
  useLayoutEffect(() => {
    if (!open || motion !== "reduced") return;
    const animation = fadeRef.current?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: EASE, fill: "both" });
    return () => animation?.cancel?.();
  }, [open, motion]);
  if (motion !== "full") {
    return <div id={id} hidden={!open}>{open ? <div ref={fadeRef}>{children}</div> : null}</div>;
  }
  const duration = visualOpen ? EXPAND_MS : COLLAPSE_MS;
  return (
    <div id={id} hidden={!open && !mounted} style={{ display: !open && !mounted ? undefined : "grid", gridTemplateRows: visualOpen ? "1fr" : "0fr", opacity: visualOpen ? 1 : 0, transition: `grid-template-rows ${duration}ms ${EASE}, opacity ${duration}ms ${EASE}` }} aria-hidden={!open || undefined} inert={!open || undefined}>
      <div className="min-h-0 overflow-hidden" style={{ transform: visualOpen ? "none" : "translateY(-4px)", transition: `transform ${duration}ms ${EASE}` }}>{mounted ? children : null}</div>
    </div>
  );
}

function ThreadChevron({ open, className }: { open: boolean; className: string }) {
  const motion = useMotionLevel();
  return (
    <svg aria-hidden viewBox="0 0 16 16" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ transform: open ? "rotate(180deg)" : "none", transition: motion === "full" ? `transform ${open ? EXPAND_MS : COLLAPSE_MS}ms ${EASE}` : "none" }}>
      <path d="m4 6 4 4 4-4" />
    </svg>
  );
}

const PAGE = 20;
function ThreadSublist({ threads, activeThreadId, onOpen }: { threads: readonly PluginSidebarThread[]; activeThreadId: string | null; onOpen: (threadId: string) => void }) {
  const [limit, setLimit] = useState(PAGE);
  const activeIndex = activeThreadId ? threads.findIndex((thread) => thread.id === activeThreadId) : -1;
  useEffect(() => { if (activeIndex >= limit) setLimit(Math.ceil((activeIndex + 1) / PAGE) * PAGE); }, [activeIndex, limit]);
  return (
    <>
      <ul className="m-0 mt-0.5 mb-1.5 ml-6 list-none border-l border-sidebar-border p-0 pl-2">
        {threads.slice(0, limit).map((thread) => {
          const dot = dotFor(thread, undefined);
          return (
            <li key={thread.id}>
              <a href={thread.href} aria-current={activeThreadId === thread.id ? "page" : undefined} aria-label={`${thread.displayTitle}, ${dot.label}`} data-roster-subthread={thread.id} onClick={(event) => plainClick(event, () => onOpen(thread.id))} className={`flex min-h-11 min-w-0 items-center gap-2 rounded-[8px] px-2 text-[13px] leading-[18px] outline-none hover:bg-sidebar-accent/50 focus-visible:ring-2 focus-visible:ring-sidebar-ring sm:min-h-8 ${activeThreadId === thread.id ? "bg-sidebar-accent font-medium" : "text-sidebar-foreground/85"}`}>
                {dot.tone === "running" ? <WorkingRing /> : <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: dot.tone === "idle" ? "transparent" : dot.color, boxShadow: dot.tone === "idle" ? "inset 0 0 0 1px var(--color-sidebar-border, currentColor)" : undefined }} />}
                <span className="min-w-0 flex-1" style={{ whiteSpace: "normal", overflowWrap: "anywhere", paddingBlock: 5 }}>{thread.displayTitle}</span>
              </a>
            </li>
          );
        })}
      </ul>
      {threads.length > limit && <button type="button" className="mb-1 ml-8 min-h-11 rounded-md px-2 py-1 text-[11px] text-muted-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring sm:min-h-8" onClick={() => setLimit((value) => value + PAGE)}>Show {Math.min(PAGE, threads.length - limit)} more</button>}
    </>
  );
}

function AgentRow({ name, current, threads, dot, working, hasResult, direct, inReview, detail, count, lead, activeThreadId, pathname, href, onActivate, onOpenThread, onNewChat, allThreads, look, onSettings }: {
  name: string; current: PluginSidebarThread | undefined; threads: readonly PluginSidebarThread[]; dot: Dot; working?: boolean; /** One of its chats has a new result, and a tap opens it. */ hasResult?: boolean; direct?: "question"; inReview?: boolean; detail?: string; count?: number; lead?: boolean;
  activeThreadId: string | null; pathname: string; href: string; onActivate: () => void; onOpenThread: (threadId: string) => void; onNewChat?: () => void; allThreads: readonly PluginSidebarThread[]; look?: RoleRecord; onSettings?: () => void;
}) {
  const { displayName } = useBotProfiles();
  const label = displayName(name);
  const navigate = useBbNavigate();
  const botId = onSettings && look && !look.isCoordinator && name.toLowerCase() !== "chief" ? roleIdentity(look) : null;
  const [actionsFor, setActionsFor] = useState<string | null>(null);
  const actionsOpen = !!botId && actionsFor === botId;
  const actionsRef = useRef<HTMLButtonElement>(null);
  const actionsId = useId();
  const listId = useId();
  const [pickerLit, setPickerLit] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const pickerRef = useRef<HTMLButtonElement>(null);
  const motion = useMotionLevel();
  const pointer = useHoverPress();
  const active = threads.some((thread) => thread.id === activeThreadId) || current?.id === activeThreadId || (activeThreadId === null && onAgentPage(name, pathname));
  // Working, stopped, offline or review status doesn't hide a result.
  const trailingDot = hasResult && (dot.tone !== "result" || inReview) ? makeDot("result", "New result") : dot;
  const trailing = trailingDotFor(trailingDot);
  return (
    <li
      data-agent={name} data-bot-label={label}
      onKeyDown={(event) => {
        if (actionsOpen && event.key === "Escape") {
          event.stopPropagation();
          setActionsFor(null);
          actionsRef.current?.focus();
          return;
        }
        if (expanded && event.key === "Escape") {
          event.stopPropagation();
          setExpanded(false);
          pickerRef.current?.focus();
        }
      }}
    >
      <div className="flex min-w-0 items-center gap-1">
        <a
          href={href} aria-current={active ? "page" : undefined} aria-label={[label, dot.label, trailingDot !== dot ? trailingDot.label : null, count ? `${count} need you` : null, detail, working && dot.tone !== "running" ? "Work in progress" : null].filter(Boolean).join(", ")} data-open-direct={direct} data-roster-thread={current?.id} data-opens-result={hasResult ? "" : undefined} title={detail ?? (trailing ? trailingDot.label : name)}
          {...pointer.bind} onClick={(event) => plainClick(event, onActivate)} style={pressTransformStyle(pointer.pressed, motion, "background-color 120ms ease, color 120ms ease")}
          className={`flex min-h-11 min-w-0 flex-1 items-center gap-1.5 rounded-[10px] pr-1 pl-2 outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring ${active ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/50"}`}
        >
          <Avatar thread={current} name={name} dot={dot} working={working} lead={lead} hovered={pointer.hovered} pressed={pointer.pressed} size={32} look={look} />
          <span className="min-w-0 flex-1 text-[14px] font-medium leading-5" style={{ overflowWrap: "anywhere", whiteSpace: "normal" }}>{label}</span>
          {trailing && <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: trailing }} data-trailing-dot={trailingDot.tone} />}
        </a>
        {onNewChat && <button
          type="button" data-new-chat={name} aria-label={`New chat with ${label}`} title={`New chat with ${label}`} onClick={(event) => { event.stopPropagation(); onNewChat(); }}
          className="flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring sm:size-8"
        >
          <svg aria-hidden viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M8 3.5v9M3.5 8h9" /></svg>
        </button>}
        {botId && <button ref={actionsRef} type="button" data-bot-actions={name}
          aria-label={`${label} actions`} aria-expanded={actionsOpen} aria-controls={actionsOpen ? actionsId : undefined}
          className="flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring sm:size-8"
          onClick={() => setActionsFor(actionsOpen ? null : botId)}>
          <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="currentColor">
            <circle cx="3" cy="8" r="1.25" /><circle cx="8" cy="8" r="1.25" /><circle cx="13" cy="8" r="1.25" />
          </svg>
        </button>}
        <button
          ref={pickerRef}
          type="button" data-thread-picker="" data-highlighted={pickerLit || undefined}
          onPointerEnter={(event) => setPickerLit(event.pointerType === "mouse")} onPointerDown={() => setPickerLit(true)}
          onPointerUp={(event) => setPickerLit(event.pointerType === "mouse")} onPointerCancel={() => setPickerLit(false)} onPointerLeave={() => setPickerLit(false)}
          aria-label={`${label} threads`} title={expanded ? `Hide ${label}'s chats & history` : `Show ${label}'s chats & history`} aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded((value) => !value)}
          className="flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring sm:size-8"
        >
          <span aria-hidden="true"><ThreadChevron open={expanded} className="size-4" /></span>
        </button>
      </div>
      {actionsOpen && <div id={actionsId} role="group" aria-label={`${label} actions`} className="my-1 rounded-xl bg-background px-2 py-2 text-foreground ring-1 ring-border">
        <button type="button" className="min-h-11 rounded-full px-4 text-sm hover:bg-accent"
          onClick={() => { setActionsFor(null); onSettings?.(); }}>Bot settings</button>
        <DeleteBot role={name} displayName={label} expectedRoleId={botId} onDeleted={() => {
          if (onAgentPage(name)) navigate.toPluginPanel(CHIEF_VIEW_PATH);
        }} />
      </div>}
      <Collapsible id={listId} open={expanded}><BotThreadList name={name} threads={threads} allThreads={allThreads} activeThreadId={activeThreadId} onOpen={onOpenThread} /></Collapsible>
    </li>
  );
}

function ChiefTile({ chief, latestChiefId, asking, result, threads, allThreads, line, dot, working, count, activeThreadId, selectedChiefId, onNavigate, onOpenThread, onNewChat }: {
  chief: PluginSidebarThread; latestChiefId?: string; /** The Chief chat with a question. */ asking?: PluginSidebarThread; /** The unread finished chat its blue dot announces and a tap opens. */ result?: PluginSidebarThread; threads: readonly PluginSidebarThread[]; allThreads: readonly PluginSidebarThread[]; selectedChiefId?: string | null; line: string; dot: Dot; working: boolean; count: number; activeThreadId: string | null; onNavigate: () => void; onOpenThread: (threadId: string) => void; onNewChat: () => void;
}) {
  const motion = useMotionLevel();
  const pointer = useHoverPress();
  const navigate = useBbNavigate();
  const trial = useHotzTrial();
  const chiefColor = useChiefColor();
  const chiefLook = useChiefLook();
  const { displayName } = useBotProfiles();
  const label = displayName("Chief");
  const listId = useId();
  const [pickerLit, setPickerLit] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const pickerRef = useRef<HTMLButtonElement>(null);
  const inChiefView = activeThreadId === null && onChiefView();
  const active = Boolean(selectedChiefId) || chief.id === activeThreadId || (activeThreadId === null && onAgentPage(CHIEF_PAGE)) || inChiefView;
  const activeChiefThreadId = selectedChiefId ?? (inChiefView ? chief.id : activeThreadId);
  const marked = asking ?? result;
  const trailingDot = result && dot.tone !== "result" ? makeDot("result", "New result") : dot;
  const trailing = trailingDotFor(trailingDot);
  return (
    <div
      data-agent="Chief" data-bot-label={label} className="pb-2"
      onKeyDown={(event) => {
        if (expanded && event.key === "Escape") {
          event.stopPropagation();
          setExpanded(false);
          pickerRef.current?.focus();
        }
      }}
    >
      <div className="flex min-w-0 items-center gap-1">
        <a
          href={(marked ?? chief).href} aria-current={active ? "page" : undefined} data-opens-result={result ? "" : undefined} aria-label={[label, dot.label, trailingDot !== dot ? trailingDot.label : null, count ? `${count} need${count === 1 ? "s" : ""} you` : null, line, working && dot.tone !== "running" ? "Work in progress" : null].filter(Boolean).join(", ")} data-roster-thread={chief.id} title={line}
          {...pointer.bind} style={pressTransformStyle(pointer.pressed, motion, "background-color 120ms ease, color 120ms ease")}
          onClick={(event) => plainClick(event, () => {
            const inChiefChat = selectedChiefId || chief.id === activeThreadId || inChiefView;
            // A dot's chat, question or result, wins over the way to Chief's page. Already open, it stays open.
            if (marked && marked.id === activeChiefThreadId) return onNavigate();
            if (inChiefChat && !marked) {
              rememberPeekFrom(selectedChiefId ?? chief.id);
              navigate.toPluginPanel("agent", { subPath: CHIEF_PAGE });
            } else if (latestChiefId && latestChiefId !== chief.id) navigate.toThread(latestChiefId);
            else navigate.toPluginPanel(CHIEF_VIEW_PATH);
            onNavigate();
          })}
          className={`flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-[10px] pr-1 pl-2 outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring ${active ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/50"}`}
        >
          <span className="relative shrink-0">
            <Avatar thread={chief} name="Chief" dot={dot} working={working} lead hovered={pointer.hovered} pressed={pointer.pressed} size={trial ? 56 : 40} look={{ ...chiefLook, color: chiefColor }} />
            {count > 0 && <span className="absolute -top-1 -right-1"><CountBadge count={count} /></span>}
            {count === 0 && trailing && <span aria-hidden data-trailing-dot={trailingDot.tone} className="absolute top-0 right-0 size-3 rounded-full ring-2 ring-sidebar" style={{ backgroundColor: trailing }} />}
          </span>
          <span className="min-w-0 flex-1 text-[14px] font-medium leading-5" style={{ overflowWrap: "anywhere", whiteSpace: "normal" }}>{label}</span>
        </a>
        <button
          type="button" data-new-chat="Chief" aria-label={`New chat with ${label}`} title={`New chat with ${label}`}
          onClick={(event) => { event.stopPropagation(); onNewChat(); }}
          className="flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring md:size-8"
        >
          <svg aria-hidden viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M8 3.5v9M3.5 8h9" /></svg>
        </button>
        <button
          ref={pickerRef}
          type="button" data-thread-picker="" data-highlighted={pickerLit || undefined}
          onPointerEnter={(event) => setPickerLit(event.pointerType === "mouse")} onPointerDown={() => setPickerLit(true)}
          onPointerUp={(event) => setPickerLit(event.pointerType === "mouse")} onPointerCancel={() => setPickerLit(false)} onPointerLeave={() => setPickerLit(false)}
          aria-label={`${label} threads`} title={expanded ? `Hide ${label}’s chats & history` : `Show ${label}’s chats & history`}
          aria-expanded={expanded} aria-controls={listId}
          onClick={() => setExpanded((value) => !value)}
          className="flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring md:size-8"
        >
          <span aria-hidden="true"><ThreadChevron open={expanded} className="size-4" /></span>
        </button>
      </div>
      <Collapsible id={listId} open={expanded}>
        <BotThreadList name="Chief" threads={threads} allThreads={allThreads} activeThreadId={activeChiefThreadId} onOpen={onOpenThread} />
      </Collapsible>
    </div>
  );
}

const browserPath = () => (typeof window === "undefined" ? "" : window.location.pathname);
function subscribeToBrowserPath(update: () => void) {
  const nav = "navigation" in window && window.navigation instanceof EventTarget ? window.navigation : null;
  nav?.addEventListener("currententrychange", update);
  window.addEventListener("popstate", update);
  return () => { nav?.removeEventListener("currententrychange", update); window.removeEventListener("popstate", update); };
}

export function SimpleRoster({ heading, roster, threads, activeThreadId, onNavigate, onStartChief, status = "ready" }: {
  heading: ReactNode; roster: Roster; threads: readonly PluginSidebarThread[]; activeThreadId: string | null; onNavigate: () => void; onStartChief: () => void; status?: "loading" | "ready" | "error";
}) {
  const pluginId = usePluginId();
  const roles = useRoles();
  const chiefLook = useChiefLook();
  const { displayName } = useBotProfiles();
  const trial = useHotzTrial();
  const motion = useMotionLevel();
  const botOpen = useBotOpen(threads);
  const openChat = useOpenChat();
  const { data: continuations } = useRoleContinuationsQuery();
  const { earlier: earlierChief } = useCoordinator();
  const prefix = `/plugins/${pluginId}/${ROLE_SWITCH_VIEW_PATH}/`;
  const pathname = useSyncExternalStore(subscribeToBrowserPath, browserPath, () => "");
  const rootId = pathname.startsWith(prefix) ? pathname.slice(prefix.length).split("/")[0] : undefined;
  const activeBotThreadId = rootId ? continuations?.[rootId] ?? rootId
    : pathname.startsWith("/plugins/") || pathname.startsWith("/settings") ? null : activeThreadId;
  const navigate = useBbNavigate();
  const looks = useMemo(
    () => new Map(roles.records.map((role) => [role.name, role])),
    [roles.records],
  );
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(() => new Set());
  const otherButtonRef = useRef<HTMLButtonElement>(null);
  const otherListId = useId();
  const toggle = (key: string) => setOpenRows((current) => { const next = new Set(current); next.has(key) ? next.delete(key) : next.add(key); return next; });
  const { chief, chiefThreads, agents } = roster;
  const activeKey = activeThreadId && chiefThreads.some((thread) => thread.id === activeThreadId) ? "chief"
    : activeThreadId && roster.otherThreads.some((thread) => thread.id === activeThreadId) ? "other" : null;
  useEffect(() => { if (activeKey) setOpenRows((current) => current.has(activeKey) ? current : new Set([...current, activeKey])); }, [activeKey]);

  const chiefSegment = pathname.startsWith(`/plugins/${pluginId}/${CHIEF_VIEW_PATH}/`) ? pathname.split("/").at(-1) : null;
  const selected = chiefSegment ?? activeBotThreadId;
  const selectedChiefId = selected && roster.placements.get(selected)?.kind === "chief" ? selected : null;
  const otherThreads = roster.otherThreads;
  // Watch only threads SimpleRoster actually displays status for (each bot's top thread, pending interactions, and unassigned Chief helpers).
  const watchedKeys = useMemo(() => {
    const seen = new Set<string>();
    const keys: string[] = [];
    const add = (thread: PluginSidebarThread | undefined) => {
      if (!thread || seen.has(thread.id)) return;
      seen.add(thread.id);
      keys.push(childKey(thread));
    };
    for (const agent of agents) {
      add(agent.threads[0]);
      for (const thread of agent.threads) {
        if (waitingForInput(thread)) add(thread);
      }
    }
    for (const thread of chiefThreads) add(thread);
    return keys.slice(0, 60);
  }, [agents, chiefThreads]);
  const details = useChildDetails(watchedKeys);
  const now = Date.now();
  const open = (threadId: string) => { rememberPeekFrom(null); openChat(threadId); onNavigate(); };
  const waitingDot = makeDot("needsYou", "Needs you");
  const waitingHelpers = chiefThreads.filter(waitingForInput);
  const waiting = waitingHelpers.length;
  const chiefChats = agents.find((agent) => agent.name === "Chief")?.threads ?? [];
  const allChiefChats = chief ? [...new Map([chief, ...chiefChats].map((thread) => [thread.id, thread])).values()] : [];
  const chiefStatus = allChiefChats.find((thread) => threadNeedsAction(thread)) ?? allChiefChats.find(isRunning) ?? chief;
  const helpersWorking = useWorkingParents(threads);
  const chiefHelping = !!chiefStatus && !threadNeedsAction(chiefStatus) && !isRunning(chiefStatus) && allChiefChats.some((thread) => helpersWorking.has(thread.id));
  const chiefWorking = allChiefChats.some((thread) => isRunning(thread) || helpersWorking.has(thread.id));
  const chiefWaiting = allChiefChats.filter(waitingForInput).length;
  // Same rule as the other bots. Chief's earlier parts were continued in its current chat, so they announce nothing.
  const chiefResult = waiting || chiefWaiting ? undefined
    : botOpen.latest(freshResults(allChiefChats, botOpen.lastTurnTimes, continuations).filter((thread) => !earlierChief.some((part) => part.threadId === thread.id)));
  const chiefAsking = allChiefChats.find(waitingForInput);
  const chiefTarget = chiefAsking ?? chiefResult ?? botOpen.targetFor(allChiefChats);
  const otherWaiting = otherThreads.filter(waitingForInput).length;

  if (status === "loading") {
    return <div className="px-5 pt-4 pb-3 text-[13px] text-muted-foreground" data-simple-roster="" data-simple-loading="" aria-busy="true">Loading your team…{heading}</div>;
  }
  return (
    <div className="px-3 pt-1 pb-3" data-simple-roster="">
      <div data-crystalbot-widgets="" style={{ display: "contents" }} />
      {chief ? (
        <ChiefTile
          chief={chief} latestChiefId={chiefTarget?.id} asking={chiefAsking} result={chiefResult} threads={allChiefChats} allThreads={threads} onOpenThread={open} onNewChat={() => { onNavigate(); botOpen.startTask("Chief"); }} selectedChiefId={trial ? null : selectedChiefId} count={waiting + chiefWaiting} activeThreadId={activeThreadId} onNavigate={onNavigate}
          line={chiefWaiting ? "Has a question for you" : chiefHelping && !waiting ? "Helpers working…" : chiefStatus && isFailed(chiefStatus) ? "Stopped" : chiefStatus && isRunning(chiefStatus) ? "Working…" : waiting ? `${displayName("Chief")}'s helpers need you (${waiting})` : chiefResult ? "Has a new result for you" : "Ready to chat"}
          working={chiefWorking}
          dot={chiefWaiting || waiting ? waitingDot : chiefHelping ? makeDot("running", "Helpers working") : chiefStatus && (threadNeedsAction(chiefStatus) || isRunning(chiefStatus)) ? dotFor(chiefStatus, undefined) : chiefResult ? makeDot("result", "New result") : makeDot("idle", "Ready")}
        />
      ) : (
        <div data-agent="Chief" data-bot-label={displayName("Chief")}>
          <a href={`/plugins/${pluginId}/${CHIEF_VIEW_PATH}`} onClick={event => plainClick(event, onStartChief)} aria-label={displayName("Chief")}
            className="flex min-h-12 w-full items-center gap-2 rounded-lg px-2 py-2 text-sm font-medium hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring">
            <Avatar name="Chief" lead look={chiefLook} dot={makeDot("idle", "Ready")} size={40} />
            {displayName("Chief")}
          </a>
        </div>
      )}
      {waiting > 0 && <ThreadSublist threads={waitingHelpers} activeThreadId={activeThreadId} onOpen={open} />}
      {heading}
      <ul className="m-0 list-none space-y-0.5 p-0" aria-label="Your team">
        {agents.filter((agent) => {
          const role = looks.get(agent.name);
          return agent.name !== "Chief" && (agent.threads.length > 0 || !role || !isUntouchedStarter(role));
        }).map((agent) => {
          const current = agent.threads[0];
          const currentDetails = current ? details.byId.get(current.id) : undefined;
          const { actionTarget, result, target } = botOpen.shortcutFor(agent.threads);
          const asking = agent.threads.filter(waitingForInput).length;
          const statusThread = actionTarget ?? current;
          const statusDetails = statusThread ? details.byId.get(statusThread.id) : undefined;
          const showStatus = statusThread !== undefined && (
            threadNeedsAction(statusThread) ||
            (statusDetails?.retry?.kind === "retry" && statusDetails.retry.at > now) ||
            (isUnreadFailure(statusThread) && Boolean(statusDetails?.retry)) ||
            (!isFailed(statusThread) && (statusDetails?.verification === "local" || statusDetails?.verification === "unverified")) ||
            Boolean(statusDetails?.reviewStage && statusDetails.reviewStage !== "passed")
          );
          const agentWorking = agent.threads.some((thread) => isRunning(thread) || helpersWorking.has(thread.id));
          return (
            <AgentRow
              key={agent.name} name={agent.name} current={current} threads={agent.threads} dot={asking ? waitingDot : actionTarget ? dotFor(actionTarget, statusDetails) : botDot(agent.threads, currentDetails, details.isLoading, botOpen.lastTurnTimes, continuations)} working={agentWorking} hasResult={!!result} direct={asking ? "question" : undefined} inReview={!!reviewDisplay(currentDetails?.reviewStage)}
              detail={asking && statusThread && hasSavedQuestion(statusThread) ? "Has a question for you" : showStatus ? lineFor(statusThread, statusDetails, false, details.isLoading) : undefined} count={asking > 1 ? asking : undefined}
              activeThreadId={activeBotThreadId} pathname={pathname} look={looks.get(agent.name)} allThreads={threads} onOpenThread={open} onNewChat={looks.has(agent.name) ? () => { onNavigate(); botOpen.startTask(agent.name); } : undefined}
              onSettings={roles.loaded ? () => {
                rememberPeekFrom(null);
                navigate.toPluginPanel("agent", { subPath: agent.name });
                onNavigate();
              } : undefined}
              href={target?.href ?? botOpen.href(agent.name, agent.threads)}
              onActivate={() => {
                rememberPeekFrom(null);
                if (target) {
                  const targetRoot = continuations ? conversationRootFor(target.id, continuations) : null;
                  const onTarget = activeBotThreadId === target.id && !onAgentPage(agent.name, browserPath()) && (!targetRoot || rootId === targetRoot);
                  if (!onTarget) openChat(target.id);
                } else {
                  botOpen.open(agent.name, agent.threads);
                }
                onNavigate();
              }}
            />
          );
        })}
      </ul>
      {otherThreads.length > 0 && (
        <div
          className="mt-2 border-t border-sidebar-border pt-2"
          data-other-threads=""
          onKeyDown={(event) => {
            if (openRows.has("other") && event.key === "Escape") {
              event.stopPropagation();
              toggle("other");
              otherButtonRef.current?.focus();
            }
          }}
        >
          <div className={`flex items-center rounded-[10px] hover:bg-sidebar-accent/50 ${motion === "off" ? "" : "transition-colors duration-100"}`}>
            <button ref={otherButtonRef} type="button" aria-expanded={openRows.has("other")} aria-controls={otherListId} onClick={() => toggle("other")} className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-[10px] px-2 text-left text-[13.5px] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-dashed border-sidebar-border" aria-hidden>
                <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M3 5h10M3 8h10M3 11h6" /></svg>
              </span>
              <span className="min-w-0 flex-1 truncate">Other threads</span>
              {otherWaiting > 0 && (
                <span className="flex shrink-0 items-center gap-1 text-[11px] font-semibold tabular-nums" style={{ color: BADGE_NEEDS_YOU_BG }} data-other-needs-you={otherWaiting} title={`${otherWaiting} need${otherWaiting === 1 ? "s" : ""} you`}>
                  <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: dotColors.needsYou }} />{otherWaiting}
                </span>
              )}
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{otherThreads.length}</span>
              <ThreadChevron open={openRows.has("other")} className="mr-1.5 ml-1 size-3.5 shrink-0 text-muted-foreground" />
            </button>
          </div>
          <Collapsible id={otherListId} open={openRows.has("other")}><ThreadSublist threads={otherThreads} activeThreadId={activeThreadId} onOpen={open} /></Collapsible>
        </div>
      )}
      {status === "error" && <p className="px-2 pt-3 text-[11px] leading-4 text-muted-foreground" role="status">Grouping unavailable right now. Every chat is still here.</p>}
      {chief && agents.every((agent) => agent.threads.length === 0) && <p className="px-2 pt-3 text-[11px] leading-4 text-muted-foreground">To assign a chat to a bot, open its ⋯ menu and choose Add to team as…</p>}
    </div>
  );
}

export function TeamNameEditor({ threads, onSave }: { threads: readonly PluginSidebarThread[]; onSave: (threadId: string, name: string) => Promise<unknown> }) {
  const motion = useMotionLevel();
  const threadId = teamNameEditStore.use();
  const [value, setValue] = useState("");
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const thread = threads.find((candidate) => candidate.id === threadId);
  useEffect(() => { if (threadId) { setValue(""); setError(false); setSaving(false); inputRef.current?.focus(); } }, [threadId]);
  useEffect(() => { if (threadId && !thread) requestTeamNameEdit(null); }, [threadId, thread]);
  useLayoutEffect(() => {
    if (!threadId || motion === "off") return;
    const animation = formRef.current?.animate?.(motion === "full" ? [{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "none" }] : [{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: EASE });
    return () => animation?.cancel?.();
  }, [threadId, motion]);
  if (!threadId || !thread) return null;
  const name = value.trim();
  const save = async () => {
    if (!name || saving) return;
    setSaving(true);
    setError(false);
    try { await onSave(threadId, name); requestTeamNameEdit(null); } catch { setError(true); } finally { setSaving(false); }
  };
  return (
    <form ref={formRef} className="mx-3 mt-2 rounded-lg border border-sidebar-border p-2 text-xs" aria-label="Name this helper" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); requestTeamNameEdit(null); } }} onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label className="block truncate text-muted-foreground" htmlFor="team-name-input">Team name for {thread.displayTitle}</label>
      <input id="team-name-input" ref={inputRef} value={value} maxLength={TEAM_NAME_MAX} placeholder="e.g. Writer" onChange={(event) => setValue(event.target.value)} className="mt-1 w-full rounded-md border border-sidebar-border bg-transparent px-2 py-2 text-base text-sidebar-foreground outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring sm:py-1 sm:text-xs" />
      <div className="mt-1.5 flex gap-1">
        <button type="submit" disabled={!name || saving} className="min-h-11 rounded-md bg-sidebar-accent px-3 py-1 font-medium outline-none hover:brightness-95 focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:opacity-50 sm:min-h-7 sm:px-2">Save</button>
        <button type="button" onClick={() => requestTeamNameEdit(null)} className="min-h-11 rounded-md px-3 py-1 text-muted-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring sm:min-h-7 sm:px-2">Cancel</button>
      </div>
      {error && <p className="mt-1 text-destructive" role="alert">Couldn’t save the name. Try again.</p>}
    </form>
  );
}

export { deriveRoster };

// Menu slots mount independently. Reuse the map while their shared inputs match.
type MenuInput = Parameters<typeof resolveTeamPlacements>[0];
const menus = new WeakMap<MenuInput["threads"], { input: MenuInput; map: ReturnType<typeof resolveTeamPlacements> }>();
export function useTeamMenu() {
  const roles = useRoles();
  const names = useSharedNullRpcQuery(teamContract, "listTeamNames");
  const simple = useSimpleMode();
  const { lineage } = useLineage();
  const { threads } = useSidebarThreads();
  const placements = useMemo(() => {
    const saved = menus.get(threads);
    const input = { threads, chiefThreadId: simple.chiefThreadId, teamNames: names.data ?? {}, roleNames: roles.names, lineage };
    if (saved && saved.input.teamNames === input.teamNames && saved.input.lineage === lineage &&
        saved.input.chiefThreadId === input.chiefThreadId && saved.input.roleNames.length === roles.names.length &&
        roles.names.every((name, i) => saved.input.roleNames[i] === name)) return saved.map;
    const map = resolveTeamPlacements(input);
    menus.set(threads, { input, map });
    return map;
  }, [threads, names.data, roles.names, simple.chiefThreadId, lineage]);
  return { roles, names, simple, lineage, placements };
}
