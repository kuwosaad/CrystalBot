import { useQuestionStatus } from "../decisions/manual-ask-card";
import { useBotProfiles } from "./bot-profile-app";
import { ChatWallpaper } from "../appearance/wallpaper-app";
import { ACTIVITY_STYLE, HelperButton, Pearl, StillAvatar, Thinking, useClassicActivity } from "../interface/classic-activity";
import { isWorkingRuntimeStatus } from "../interface/working-status";
import { HeaderGlass } from "../interface/classic-glass";
import { PearlChief, isDefaultChief, useHotzTrial, setHotzTrial, withTrialRecovery } from "../interface/hotz-trial-app";
import { useChiefLook } from "./bot-look-app";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  type PluginAppBuilder,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ActivityAvatar } from "../activity/activity-avatar";
import { AgentAvatar, type AvatarDotInfo } from "../appearance/avatar-motion";
import { EASE, pressTransformStyle, useMotionLevel } from "../appearance/motion";
import { useRoleAvatars } from "./role-avatars-app";
import { useChiefColor } from "./role-color-app";
import { CHIEF_PAGE, PEEK_PATH, rememberPeekFrom } from "./role-page-nav";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { useLineage, useRoles, useSimpleMode } from "../interface/simple-mode-app";
import { teamContract, type RoleEyes, type RoleShape, type RoleRecord } from "../team/team";
import { type Lineage, type LineageThread } from "../team/team-lineage";
import { helperNeedsYou, isFailed, isRunning } from "../chat/thread-groups";
import { resolveThreadBot, useHoverPress } from "../interface/ui-shared";

export interface BotHeaderIdentity {
  name: string;
  isChief: boolean;
  color: string | null;
  tintHex: string;
  hasCustomColor: boolean;
  eyes: RoleEyes | null;
  shape?: RoleShape | null;
  eyeColor?: string | null;
  dot: AvatarDotInfo;
}

const IDLE_DOT: AvatarDotInfo = { color: "#94a3b8", label: "Free", tone: "idle" };
const HEADER_ROW = '[data-testid="app-page-header-content-row"]';

function dotForThread(thread: Partial<PluginSidebarThread> | undefined): AvatarDotInfo {
  if (!thread?.activity) return IDLE_DOT;
  const full = thread as PluginSidebarThread;
  if (helperNeedsYou(full)) return { color: "#d97706", label: "Needs you", tone: "needsYou" };
  if (isRunning(full)) return { color: "#22c55e", label: "Working", tone: "running" };
  if (isFailed(full)) return { ...IDLE_DOT, label: "Stopped" };
  if (full.isUnread) return { color: "#3b82f6", label: "New result", tone: "result" };
  return IDLE_DOT;
}

export function resolveBotHeaderIdentity(args: {
  threadId: string | null;
  threads: readonly (LineageThread & Partial<PluginSidebarThread>)[];
  chiefThreadId: string | null;
  chiefColor?: string | null;
  teamNames: Readonly<Record<string, string>>;
  roles: readonly Pick<RoleRecord, "name" | "color" | "eyes" | "shape" | "eyeColor">[];
  lineage?: Lineage;
  forceChief?: boolean;
}): BotHeaderIdentity | null {
  const bot = resolveThreadBot(args);
  if (!bot) return null;
  const dot = dotForThread(args.threadId ? args.threads.find((thread) => thread.id === args.threadId) : undefined);
  if (bot.kind === "chief") {
    return {
      name: CHIEF_PAGE,
      isChief: true,
      color: bot.color,
      tintHex: bot.tintHex,
      hasCustomColor: bot.hasCustomColor,
      eyes: null,
      dot,
    };
  }
  return {
    name: bot.name,
    isChief: false,
    color: bot.role?.color ?? null,
    tintHex: bot.tintHex,
    hasCustomColor: true,
    eyes: bot.role?.eyes ?? null,
    shape: bot.role?.shape ?? null,
    eyeColor: bot.role?.eyeColor ?? null,
    dot,
  };
}

function findHeaderRow(anchor: HTMLElement | null): HTMLElement | null {
  if (!anchor || typeof document === "undefined") return null;
  for (const scope of ["[data-pane-content]", "[data-split-pane-id]", "[data-panel]", "[data-app-content-shell]"]) {
    const row = anchor.closest<HTMLElement>(scope)?.querySelector<HTMLElement>(HEADER_ROW);
    if (row) return row;
  }
  const rows = document.querySelectorAll<HTMLElement>(HEADER_ROW);
  return rows.length === 1 ? rows[0] : null;
}

// Share one reservation per row: Chief can mount more than one header pill.
const headerReservations = new WeakMap<HTMLElement, { add: (pill: HTMLElement) => () => void }>();

export function reserveBotHeaderSpace(row: HTMLElement, pill: HTMLElement): () => void {
  let reservation = headerReservations.get(row);
  if (!reservation) {
    const owners = new Map<symbol, HTMLElement>();
    const originalPosition = row.style.position;
    const positioned = window.getComputedStyle(row).position === "static";
    if (positioned) row.style.position = "relative";
    let group: HTMLElement | null = null;
    let originalWidth = "";
    let originalPriority = "";
    const restoreWidth = () => {
      group?.style.setProperty("max-width", originalWidth, originalPriority);
      group = null;
    };
    const update = () => {
      // The host may insert or replace the title without remounting the pill.
      let next = row.querySelector<HTMLElement>(".bb-thread-title");
      const title = next ?? row.querySelector("[data-chief-panel-title]");
      for (const owner of owners.values()) {
        const label = owner.querySelector<HTMLElement>("[data-bot-pill-name],[data-chief-pill-name]");
        if (label) label.hidden = !!title && title.textContent?.trim() === label.textContent?.trim();
      }
      while (next?.parentElement && next.parentElement.parentElement !== row) {
        next = next.parentElement;
      }
      if (next?.parentElement?.parentElement !== row) next = null;
      if (next !== group) {
        restoreWidth();
        group = next;
        originalWidth = group?.style.getPropertyValue("max-width") ?? "";
        originalPriority = group?.style.getPropertyPriority("max-width") ?? "";
      }
      // Preserve the title and its menu on the left, and the host actions on
      // the right. Touch controls are wider, even at the same viewport size.
      const bounds = row.getBoundingClientRect();
      for (const owner of owners.values()) {
        const hasHelpers = Boolean(owner.querySelector("[data-classic-helper-count]"));
        if (!hasHelpers && bounds.width === 0) {
          for (const prop of ["--classic-space", "--classic-center"]) owner.style.removeProperty(prop);
          owner.removeAttribute("data-classic-compact");
          continue;
        }
        const mid = bounds.left + bounds.width / 2;
        const groupRect = group?.getBoundingClientRect();
        const controls = Array.from(row.querySelectorAll<HTMLElement>("button, a"))
          .filter(el => !el.closest("[data-bot-header-center]") && el.offsetWidth);
        const leftControls = controls.filter(el => group?.contains(el));
        const otherControls = controls.filter(el => !group?.contains(el)).map(el => ({ rect: el.getBoundingClientRect() }));
        const isLeftSide = (rect: DOMRect) =>
          groupRect ? rect.right <= groupRect.left + 4 : rect.left + rect.width / 2 < mid;
        const leftOuter = otherControls.filter(({ rect }) => isLeftSide(rect));
        const rightOuter = otherControls.filter(({ rect }) => !isLeftSide(rect));
        const outerLeftEdge = leftOuter.length
          ? Math.max(...leftOuter.map(({ rect }) => rect.right + 8))
          : bounds.left + (groupRect ? 0 : 44);
        const leftEdge = groupRect
          ? Math.max(outerLeftEdge, groupRect.left + 60 + leftControls.reduce((sum, el) => sum + el.offsetWidth + 8, 0))
          : Math.max(bounds.left + 8, outerLeftEdge);
        const rightEdge = Math.min(bounds.right, ...rightOuter.map(({ rect }) => rect.left)) - 5;
        const cap = hasHelpers ? 260 : 240;
        const minSpace = hasHelpers ? 0 : Math.min(96, bounds.width);
        const space = Math.max(minSpace, Math.min(cap, rightEdge - leftEdge));
        owner.style.setProperty("--classic-space", space + "px");
        owner.toggleAttribute("data-classic-compact", hasHelpers && space < 138 && !!group);
        const half = owner.offsetWidth / 2;
        const phoneTitle = group && window.matchMedia?.("(pointer:coarse) and (width < 768px)").matches;
        const preferred = phoneTitle ? rightEdge - half : mid;
        const center = rightEdge - leftEdge < owner.offsetWidth
          ? (leftEdge + rightEdge) / 2
          : Math.min(rightEdge - half, Math.max(leftEdge + half, preferred));
        owner.style.setProperty("--classic-center", center - bounds.left + "px");
      }
      if (!group || !owners.size) return;
      const left = Math.min(...Array.from(owners.values(), (owner) => owner.getBoundingClientRect().left));
      const width = `${Math.max(0, left - group.getBoundingClientRect().left - 8)}px`;
      if (group.style.maxWidth !== width) group.style.setProperty("max-width", width);
    };
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    resize?.observe(row);
    if (!resize) window.addEventListener("resize", update);
    const mutations = typeof MutationObserver !== "undefined" ? new MutationObserver(update) : null;
    mutations?.observe(row, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class"] });
    reservation = {
      add(owner) {
        const token = Symbol();
        owners.set(token, owner);
        resize?.observe(owner);
        update();
        return () => {
          if (!owners.delete(token)) return;
          for (const prop of ["--classic-space", "--classic-center"]) owner.style.removeProperty(prop);
          owner.removeAttribute("data-classic-compact");
          if (!Array.from(owners.values()).includes(owner)) resize?.unobserve(owner);
          if (owners.size) {
            update();
            return;
          }
          resize?.disconnect();
          mutations?.disconnect();
          window.removeEventListener("resize", update);
          restoreWidth();
          if (positioned) row.style.position = originalPosition;
          headerReservations.delete(row);
        };
      },
    };
    headerReservations.set(row, reservation);
  }
  return reservation.add(pill);
}

export function BotHeaderPill({
  thread,
  identity,
  threadId,
  onOpenPage,
  working = false,
  mergedChief = false,
  hideHelperCount = false,
  headerRow,
}: {
  thread?: PluginSidebarThread;
  identity: BotHeaderIdentity;
  headerRow: HTMLElement;
  threadId: string | null;
  onOpenPage: () => void;
  working?: boolean;
  mergedChief?: boolean;
  hideHelperCount?: boolean;
}) {
  const { displayName } = useBotProfiles();
  const pillRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (pillRef.current) return reserveBotHeaderSpace(headerRow, pillRef.current);
  }, [headerRow]);
  const motion = useMotionLevel();
  const trial = useHotzTrial();
  const custom = useRoleAvatars().avatarFor(identity.name);
  const chiefLook = useChiefLook();
  const { hovered, pressed, bind } = useHoverPress();

  const activity = useClassicActivity(headerRow, trial ? null : threadId, working);
  const helpers = !trial && !hideHelperCount && activity?.helpers;
  const pearl = isDefaultChief(identity.isChief, custom, { ...chiefLook, color: identity.color });
  const look = identity.isChief ? chiefLook : identity;
  function avatar(size: number, inHeader: boolean) {
    if (trial && pearl) return <PearlChief size={size} mood={identity.dot.tone} />;
    if (pearl && (!inHeader || (helpers && identity.dot.tone === "running"))) return <Pearl />;
    if (!trial && custom && motion !== "full" && !custom.stillDataUrl) {
      const fallbackAvatar = <AgentAvatar name={identity.name} lead={identity.isChief} dot={identity.dot}
        color={identity.color} eyeColor={look.eyeColor} shape={look.shape} eyes={look.eyes} size={size}
        motionOverride="off" hovered={inHeader && hovered} pressed={inHeader && pressed} />;
      return <StillAvatar src={custom.dataUrl} size={size} fallback={fallbackAvatar} />;
    }
    return <ActivityAvatar thread={thread} name={identity.name} lead={identity.isChief} dot={identity.dot}
      color={identity.color} eyeColor={look.eyeColor} shape={look.shape} eyes={look.eyes}
      avatar={custom?.dataUrl} avatarStill={custom?.stillDataUrl} size={size}
      motionOverride={custom && !trial && motion !== "full" ? "off" : undefined}
      hovered={inHeader && hovered} pressed={inHeader && pressed} />;
  }
  const bgColor = identity.hasCustomColor
    ? `color-mix(in oklab, ${identity.tintHex} 14%, var(--background))`
    : `color-mix(in oklab, var(--foreground) 6%, var(--background))`;
  const borderColor = identity.hasCustomColor
    ? `color-mix(in oklab, ${identity.tintHex} 32%, var(--border))`
    : `color-mix(in oklab, var(--foreground) 14%, transparent)`;
  const classicTint = identity.hasCustomColor
    ? { "--classic-pill-tint": bgColor, "--classic-pill-border": borderColor }
    : {};
  // Keep the small Classic label legible over the tinted header.
  const labelColor = identity.hasCustomColor
    ? `color-mix(in oklab, ${identity.tintHex} ${trial ? 66 : 22}%, var(--foreground))`
    : "var(--foreground)";

  return (
    <>
      {!trial && <><HeaderGlass /><style>{ACTIVITY_STYLE}</style></>}
      {!trial && working && activity?.host && <Thinking target={activity.host} native={activity.status}
        name={displayName(identity.name)} moving={motion === "full"}
        threadId={threadId} runtimeStatus={thread?.runtimeStatus}
        avatar={avatar(30, false)} />}
      <div
        ref={pillRef}
        data-bot-header-center=""
        data-classic-merged={mergedChief && !trial || undefined}
        data-classic-glass-pill={helpers ? "" : undefined}
        style={{
          position: "absolute",
          left: "var(--classic-center, 50%)",
          top: "50%",
          transform: "translate(-50%, -50%)",
          zIndex: 20,
          maxWidth: helpers ? "var(--classic-space, 49%)" : "var(--classic-space, min(240px, 42%))",
          ...(helpers ? classicTint : {}),
          pointerEvents: "none",
        }}
      >
        <button
          type="button"
          data-bot-header-pill={identity.name}
          data-classic-glass-pill={trial || helpers ? undefined : ""}
          data-bot-header-thread={threadId ?? ""}
          aria-label={`Open ${displayName(identity.name)}'s settings${identity.dot.tone === "needsYou" ? ", Needs you" : ""}`}
          title={`Open ${displayName(identity.name)}'s settings`}
          onClick={onOpenPage}
          {...bind}
          className="pointer-events-auto box-border inline-flex min-h-11 max-w-full cursor-pointer items-center gap-2 rounded-full py-0 pr-2.5 pl-1.5 text-[13.5px] font-medium leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0 sm:py-1"
          style={{
            pointerEvents: "auto",
            ...(trial ? { backgroundColor: bgColor, border: `1px solid ${borderColor}`, color: labelColor }
              : identity.hasCustomColor ? { ...classicTint, color: labelColor } : {}),
            ...pressTransformStyle(helpers ? false : pressed, motion, `background-color 180ms ${EASE}, border-color 180ms ${EASE}, color 180ms ${EASE}`),
          }}
        >
          {avatar(24, true)}
          {identity.dot.tone === "needsYou" && <span title={identity.dot.label} className="size-2 shrink-0 rounded-full" style={{ backgroundColor: identity.dot.color }} />}
          <span data-bot-pill-name={!trial ? "" : undefined} data-chief-pill-name={identity.isChief && !trial ? "" : undefined} className="min-w-0 truncate">{trial && identity.isChief ? "Settings" : displayName(identity.name)}</span>
          <svg aria-hidden="true" data-pill-chevron="" viewBox="0 0 12 12" className="size-3 shrink-0 opacity-50" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M4.5 2.5 8 6l-3.5 3.5" /></svg>
        </button>
        {helpers && <HelperButton helpers={helpers} headerRow={headerRow} moving={motion === "full"} />}
      </div>
    </>
  );
}

function BotHeaderPortal({ threadId, forceChief = false, mergedPanel = false, nativeChiefTitle = false, hideHelperCount = false }: { threadId: string | null; forceChief?: boolean; mergedPanel?: boolean; nativeChiefTitle?: boolean; hideHelperCount?: boolean }) {
  const simple = useSimpleMode();
  const trial = useHotzTrial();
  const threads = useQuestionStatus(useSidebarThreads().threads);
  const roles = useRoles();
  const { lineage } = useLineage();
  const chiefColor = useChiefColor();
  const namesQuery = useSharedNullRpcQuery(teamContract, "listTeamNames");
  const navigate = useBbNavigate();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const active = threads.find(thread => thread.id === threadId);
  const working = Boolean(active && isWorkingRuntimeStatus(active.runtimeStatus) && !helperNeedsYou(active));
  const [headerRow, setHeaderRow] = useState<HTMLElement | null>(null);

  const identity = useMemo(() => {
    if (simple.mode !== "simple" && !trial) return null;
    return resolveBotHeaderIdentity({
      threadId,
      threads,
      chiefThreadId: simple.chiefThreadId,
      chiefColor,
      teamNames: namesQuery.data ?? {},
      roles: roles.records,
      lineage,
      forceChief,
    });
  }, [trial, simple.mode, simple.chiefThreadId, threadId, threads, chiefColor, namesQuery.data, roles.records, lineage, forceChief]);

  useLayoutEffect(() => {
    if (!identity) return setHeaderRow(null);
    const found = findHeaderRow(anchorRef.current);
    if (found) return setHeaderRow(found);
    let raf: number | undefined;
    let tries = 0;
    const retry = () => {
      const next = findHeaderRow(anchorRef.current);
      if (next || ++tries >= 8) {
        setHeaderRow(next);
        return;
      }
      raf = window.requestAnimationFrame?.(retry);
    };
    raf = window.requestAnimationFrame?.(retry);
    return () => {
      if (raf !== undefined) window.cancelAnimationFrame?.(raf);
    };
  }, [identity, threadId]);

  const openPage = () => {
    if (!identity) return;
    rememberPeekFrom(threadId);
    navigate.toPluginPanel(PEEK_PATH, { subPath: identity.name });
  };

  if (trial && identity && forceChief) {
    return <TrialIdentity identity={identity} nativeChiefTitle={nativeChiefTitle} onOpenPage={openPage} />;
  }

  if (!identity) return null;

  return (
    <>
      <span ref={anchorRef} hidden aria-hidden="true" data-bot-header-anchor="" />
      {!trial && identity && headerRow && <ChatWallpaper key={identity.name} name={identity.name} headerRow={headerRow} />}
      {identity && headerRow
        ? createPortal(
            <BotHeaderPill
              thread={active}
              identity={identity}
              key={threadId}
              mergedChief={forceChief || mergedPanel}
              hideHelperCount={hideHelperCount}
              working={working}
              headerRow={headerRow}
              threadId={threadId}
              onOpenPage={openPage}
            />,
            headerRow,
          )
        : null}
    </>
  );
}

export function RoleHeaderIdentity({ threadId, mergedPanel = false }: { threadId: string | null; mergedPanel?: boolean }) {
  return <BotHeaderPortal threadId={threadId} mergedPanel={mergedPanel} />;
}

export function ChiefHeaderIdentity({ threadId, nativeChiefTitle = false, hideHelperCount = false }: { threadId: string | null; nativeChiefTitle?: boolean; hideHelperCount?: boolean }) {
  return <BotHeaderPortal threadId={threadId} forceChief nativeChiefTitle={nativeChiefTitle} hideHelperCount={hideHelperCount} />;
}

export function registerBotHeader(app: PluginAppBuilder) {
  app.slots.experimental_threadHeaderRow({ id: "simple-bot-header", component: withTrialRecovery(RoleHeaderIdentity) });
}

function TrialIdentity({ identity, nativeChiefTitle, onOpenPage }: { identity: BotHeaderIdentity; nativeChiefTitle: boolean; onOpenPage: () => void }) {
  const { displayName } = useBotProfiles();
  const custom = useRoleAvatars().avatarFor(identity.name);
  const chiefLook = useChiefLook();
  const look = identity.isChief ? chiefLook : identity;
  const pearl = isDefaultChief(identity.isChief, custom, { ...look, color: identity.color });
  return <header className="hotz-identity" data-hotz-identity={identity.name}>
    <button type="button" className="hotz-classic-return" onClick={() => setHotzTrial(false)}>Classic</button>
    <button type="button" aria-label={`Open ${displayName(identity.name)}'s settings`} onClick={onOpenPage}>
      {pearl ? <PearlChief size={88} mood={identity.dot.tone} /> : <AgentAvatar name={identity.name} lead={identity.isChief} dot={identity.dot} size={104} color={identity.color} eyeColor={look.eyeColor} shape={look.shape} eyes={look.eyes} avatar={custom?.dataUrl ?? null} avatarStill={custom?.stillDataUrl ?? null} />}
    </button>
    <h1 className={nativeChiefTitle && identity.isChief ? "sr-only" : undefined}>{displayName(identity.name)}</h1>
  </header>;
}
