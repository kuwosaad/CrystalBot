import { DeleteBot } from "../bots/delete-bot-app";
import { BotAutomations } from "../bots/bot-automations-app";
import { useQuestionStatus } from "../decisions/manual-ask-card";
import { AutonomyDial } from "../decisions/autonomy-dial";
import { BotDefaults } from "../bots/add-bot-app";
import { ShowStepsSwitch } from "../chat/bot-steps-app";
import { BotProfileEditor, useBotProfiles } from "../bots/bot-profile-app";
import { WallpaperSettings } from "../appearance/wallpaper-app";
import { CHIEF_VIEW_PATH, useCoordinator, useOpenChat, useRoleContinuationsQuery } from "../chat/chat-view-app";
import { PearlChief, isDefaultChief, useHotzTrial } from "./hotz-trial-app";
import { BotLookSection, useChiefLook } from "../bots/bot-look-app";
import {
  experimental_useRpcQuery as useRpcQuery,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  experimental_useRpcMutation as useRpcMutation,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { roleSkillsContract } from "../bots/role-skills-contract";
import { useBotOpen } from "../bots/bot-home-app";
import { BotColorSection, useChiefColor } from "../bots/role-color-app";
import { ActivityAvatar } from "../activity/activity-avatar";
import { paletteForAgent } from "../appearance/avatar-motion";
import { EASE, useMotionLevel } from "../appearance/motion";
import { RoleAvatarPicker, useRoleAvatars } from "../bots/role-avatars-app";
import { useSharedNullRpcQuery } from "./shared-rpc-query";
import { childKey, lineFor, useChildDetails } from "../team/parent-board-app";
import { parentThreadContract } from "../team/parent-threads";
import { botDot, useLineage, useRoleContinuations, useRoles, type Dot } from "./simple-mode-app";
import { botPageOrigin, CHIEF_PAGE, peekFrom, peekPanel, markChiefBack } from "../bots/role-page-nav";
import { resolvePlacements } from "../team/team-lineage";
import { agentNameFor, attentionRank, eligibleBotThreads, latestBotChat, roleIdentity, teamContract } from "../team/team";
import { relativeTime } from "../chat/thread-groups";
import { ChatMenuButton, MainChatNotice } from "../chat/chat-menu-app";
import { chatMenuContract } from "../chat/chat-menu";
import { CHIEF_ACTIVITY_PATH } from "../chief/chief-activity-app";

export const PEEK_PANEL_PATH = "agent";

/** The agent named by the panel's sub-path ("Builder", or a custom name). */
export function agentFromSubPath(subPath: string, roles?: readonly string[]): string | null {
  const segment = subPath.split("/")[0] ?? "";
  try {
    return agentNameFor(decodeURIComponent(segment), roles);
  } catch {
    return null;
  }
}

// Thin outline icons drawn here so every row has a real icon, not the host's fallback.
const ICONS = {
  pencil: "M4 20h4L19 9l-4-4L4 16v4ZM13.5 6.5l4 4",
  lines: "M4 6h16M4 12h16M4 18h10",
  sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3ZM19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7L19 16Z",
  face: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9 10h.01M15 10h.01M8.5 14.5a4.5 4.5 0 0 0 7 0",
  photo: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM4 16l5-5 4 4 3-3 4 4M15.5 8.5h.01",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7.5V12l3 2",
  sliders: "M4 7h10M18 7h2M4 17h4M12 17h8M14 5v4M8 15v4",
} as const;
const CHEVRON = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M6 3.5 10.5 8 6 12.5'/%3E%3C/svg%3E")`;
function RowIcon({ d }: { d: string }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 shrink-0 text-muted-foreground" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>;
}

const pill = "inline-flex h-8 items-center rounded-full px-3.5 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
const heroPill = "inline-flex min-h-11 sm:min-h-9 items-center justify-center gap-1.5 rounded-full px-4 text-[13px] font-medium outline-none transition-[background-color,opacity,transform] duration-150 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/**
 * A read-only overview of one agent: what it's doing now, its latest results,
 * and every thread it has had, archived ones included. "Open chat" leads to
 * the agent's current thread, where the user can type to it directly.
 */
export function AgentPeekPage({ subPath }: PluginNavPanelProps) {
  const profiles = useBotProfiles();
  const trial = useHotzTrial();
  const navigate = useBbNavigate();
  const roles = useRoles();
  const name = agentFromSubPath(subPath, roles.names);
  const [advancedOpened, setAdvancedOpened] = useState(false);
  const motion = useMotionLevel();
  const heroRef = useRef<HTMLElement>(null);
  const { threads: sidebarThreads } = useSidebarThreads();
  const threads = useQuestionStatus(useRoleContinuations(sidebarThreads));
  const names = useSharedNullRpcQuery(teamContract, "listTeamNames");
  const simple = useSharedNullRpcQuery(teamContract, "getSimpleMode");
  const parents = useSharedNullRpcQuery(parentThreadContract, "listParentThreads");
  const history = useRpcQuery({ contract: teamContract, method: "agentHistory", input: { name: name ?? "unknown" } });
  const continuations = useRoleContinuationsQuery();
  const openRoleChat = useOpenChat();

  const { lineage } = useLineage();
  const chiefSetting = simple.data?.chiefThreadId ?? null;
  const coordinator = useCoordinator();
  // The same placement rules as the roster, so inherited threads count too.
  const placements = useMemo(() => resolvePlacements({
    threads, teamNames: names.data ?? {}, roleFor: (value) => agentNameFor(value, roles.names), chiefThreadId: chiefSetting,
    edges: lineage.edges, optedOut: new Set(lineage.optedOut),
  }), [threads, names.data, roles.names, chiefSetting, lineage]);
  const isChiefPage = name === CHIEF_PAGE;
  const chiefColor = useChiefColor();
  const chiefLook = useChiefLook();
  const roleAvatars = useRoleAvatars();
  const belongs = (id: string) => {
    const placement = placements.get(id);
    return isChiefPage ? placement?.kind === "chief" || (placement?.kind === "agent" && placement.agent === "Chief") : placement?.kind === "agent" && placement.agent === name;
  };
  const active = useMemo(() => {
    const list = threads.filter((thread) => !thread.isArchived && !thread.isHidden && name !== null && belongs(thread.id));
    return list.sort((a, b) => attentionRank(a) - attentionRank(b) || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  }, [threads, name, placements]);
  const current = active[0];
  // Back and Open chat return to the thread this page was opened from.
  const from = isChiefPage
    ? threads.find((thread) => thread.id === peekFrom() && (belongs(thread.id) || coordinator.earlier.some((entry) => entry.threadId === thread.id)))
    : name ? botPageOrigin(threads, placements, name) : undefined;
  // Any real role has a main chat and can start tasks; the Chief has its own thread.
  const canStartChat = name !== null && (isChiefPage || roles.names.includes(name));
  // Roles open through their main chat. The Chief (and names that aren't roles) return to where you came from.
  const chatTarget = from && (isChiefPage || belongs(from.id)) ? from : canStartChat && !isChiefPage ? undefined : latestBotChat(active, continuations.data ?? {});
  function openChat(threadId: string) {
    // Restore the merged conversation only while it still represents this chat.
    const [panel, root] = peekPanel();
    if (from?.id === threadId) {
      const chiefCurrent = chiefSetting ?? coordinator.current?.threadId ?? null;
      if (isChiefPage && panel === "chief" && (root ? root === threadId : chiefCurrent === threadId)) {
        markChiefBack(threadId);
        return navigate.toPluginPanel("chief", { subPath: root ?? "" });
      }
      if (!isChiefPage && panel === "conversation" && root && (continuations.data?.[root] ?? root) === threadId) {
        markChiefBack(threadId);
        return navigate.toPluginPanel("conversation", { subPath: root });
      }
    }
    if (isChiefPage && coordinator.earlier.length > 0 && threadId === (chiefSetting ?? coordinator.current?.threadId)) {
      return navigate.toPluginPanel(CHIEF_VIEW_PATH);
    }
    openRoleChat(threadId);
  }
  const homes = useBotOpen(active);
  const latestChat = latestBotChat(active, continuations.data ?? {}, homes.lastTurnTimes);
  const details = useChildDetails(current ? [childKey(current)] : []);
  const chiefId = simple.data?.chiefThreadId ?? parents.data?.find((id) => threads.some((thread) => thread.id === id && !thread.isArchived)) ?? null;
  const now = Date.now();

  useLayoutEffect(() => {
    if (!name || motion === "off") return;
    const animation = heroRef.current?.animate?.(
      motion === "full"
        ? [{ opacity: 0, transform: "translate3d(0, 6px, 0) scale(0.965)" }, { opacity: 1, transform: "none" }]
        : [{ opacity: 0 }, { opacity: 1 }],
      { duration: motion === "full" ? 220 : 150, easing: EASE, fill: "both" },
    );
    return () => animation?.cancel?.();
  }, [name, motion]);

  // Older chats bb's sidebar no longer lists still get bb's menu: their menu data comes from bb directly.
  const listedIds = new Set(sidebarThreads.map((thread) => thread.id));
  const unlisted = (history.data?.threads ?? []).map((row) => row.threadId).filter((id) => !listedIds.has(id)).slice(0, 200);
  const fetched = useRpcQuery({ contract: chatMenuContract, method: "chatMenuTargets", input: { threadIds: unlisted }, enabled: unlisted.length > 0 });

  if (!name) {
    return <div className="p-5 text-sm text-muted-foreground">This bot couldn’t be found.</div>;
  }
  const entry = current ? details.byId.get(current.id) : undefined;
  const roleLook = roles.records.find((role) => role.name === name);
  const look = isChiefPage ? { ...chiefLook, color: chiefColor } : roleLook;
  const customAvatar = roleAvatars.avatarFor(name);
  const base: Dot = current ? botDot(active, entry, details.isLoading, homes.lastTurnTimes) : { color: "#9ca3af", label: "Free", tone: "idle" };
  // "Free" means no threads at all; an agent with threads but nothing running is idle.
  const dot: Dot = current && base.label === "Free" ? { ...base, label: "Idle" } : base;
  const historyRows = history.data?.threads ?? [];
  const historyIds = new Set(historyRows.map((row) => row.threadId));
  const rows = historyRows.filter((row) => {
    const latest = continuations.data?.[row.threadId];
    return !latest || latest === row.threadId || !historyIds.has(latest);
  });
  const activeRows = rows.filter((row) => !row.archived);
  // The one main chat: the saved one, or its latest part after a harness switch.
  const botId = roleLook && roleIdentity(roleLook);
  const savedHome = roleLook?.home;
  const mainId = savedHome ? continuations.data?.[savedHome] ?? savedHome : null;
  const sidebarById = new Map(sidebarThreads.map((thread) => [thread.id, thread]));
  const fetchedById = new Map((fetched.data?.targets ?? []).map((target) => [target.id, target]));
  const confirmedMissing = new Set(fetched.data?.missing ?? []);
  // The chats an automation can run in: the main one first, then the latest. bb's sidebar drops older open chats, so add those from the history.
  const chatRank = (id: string) => id === (isChiefPage ? chiefId : mainId) ? 0 : id === latestChat?.id ? 1 : 2;
  const listedChats = eligibleBotThreads(active, continuations.data ?? {}).map((thread) => ({ threadId: thread.id, title: thread.displayTitle }));
  const automationChats = [...listedChats, ...activeRows.filter((row) => !listedIds.has(row.threadId) && !confirmedMissing.has(row.threadId))
    .map(({ threadId, title }) => ({ threadId, title }))].sort((a, b) => chatRank(a.threadId) - chatRank(b.threadId));
  const titleOf = (threadId: string) => rows.find((row) => row.threadId === threadId)?.title ?? sidebarById.get(threadId)?.displayTitle ?? "that chat";
  /** A chat row: open on tap, bb's ⋯ menu beside it (Rename, Pin, Make main chat, Move, Archive, Delete). */
  const chatRow = (row: { threadId: string; title: string; updatedAt: number }, archived: boolean) => {
    const thread = sidebarById.get(row.threadId);
    return (
      <li key={row.threadId} className="flex min-w-0 items-center gap-1" data-chat-row={row.threadId}>
        <button type="button" onClick={() => openChat(row.threadId)} className={`flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-[10px] px-3 text-left text-sm outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9 ${archived ? "text-muted-foreground" : ""}`}>
          <span className="min-w-0 flex-1 truncate">{row.title}</span>
          {row.threadId === mainId && <span className="shrink-0 rounded-full bg-accent px-2 py-0.5 text-[11px] text-foreground" data-main-chat-badge="">Main chat</span>}
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{relativeTime(row.updatedAt, now)}</span>
        </button>
        {thread ? <ChatMenuButton target={thread} title={row.title} />
          : fetchedById.has(row.threadId) ? <ChatMenuButton target={fetchedById.get(row.threadId)!} title={row.title} />
            : <span className="flex min-h-11 shrink-0 items-center px-2 text-[11px] text-muted-foreground sm:min-h-8" data-chat-menu-unavailable={row.threadId}>
              {fetched.data === undefined && !fetched.error ? "…" : confirmedMissing.has(row.threadId) ? "Not found in bb" : "Actions unavailable"}
            </span>}
      </li>
    );
  };
  const archivedRows = rows.filter((row) => row.archived);
  const results = rows.filter((row) => row.summary && row.threadId !== current?.id).slice(0, 3);
  const displayName = profiles.displayName(name);
  const description = profiles.profiles[name]?.description ?? roleLook?.description ?? "";
  const hasRoleTint = !isChiefPage || Boolean(chiefColor && chiefColor.trim());
  const botTint = hasRoleTint ? paletteForAgent(name, isChiefPage, look?.color).mid : "#71717a";
  const pressClass = motion === "full" ? "active:scale-[0.97]" : "";

  return (
    <div className="h-full overflow-y-auto" data-agent-peek={name} data-classic-profile={trial ? undefined : ""}>
      {!trial && <style>{`
        [data-agent-peek] [data-bot-settings]{background-color:color-mix(in oklab,var(--foreground) 4%,var(--background));border-radius:20px;padding:8px 14px 18px}
        [data-agent-peek] [data-bot-settings]>details>summary{min-height:54px;display:flex;align-items:center;gap:14px;font-size:16px;cursor:pointer;border-radius:12px;padding:10px 8px;list-style:none}
        [data-agent-peek] [data-bot-settings]>details>summary:after,[data-agent-peek] [data-bot-settings]>[data-wallpaper-open]:after{content:"";flex:none;width:16px;height:16px;margin-left:auto;background:var(--muted-foreground);-webkit-mask:${CHEVRON} center/contain no-repeat;mask:${CHEVRON} center/contain no-repeat;transition:transform .2s}
        [data-agent-peek] [data-bot-settings]>details[open]>summary:after{transform:rotate(90deg)}
        [data-agent-peek] [data-bot-settings]>[data-wallpaper-open]:has(img):after{margin-left:0}
        @media (forced-colors:active){[data-agent-peek] [data-bot-settings]>details>summary:after,[data-agent-peek] [data-bot-settings]>[data-wallpaper-open]:after{background-color:CanvasText;forced-color-adjust:none}}
        [data-agent-peek] [data-bot-settings]>details>summary::-webkit-details-marker{display:none}
        [data-agent-peek] [data-bot-settings]>:is(details,[data-wallpaper-open]):not(:first-child){border-top:1px solid var(--border)}
      `}</style>}
      <div className="mx-auto w-full max-w-[640px] px-5 pt-4 pb-[max(2.5rem,env(safe-area-inset-bottom))]">
        {from && (
          <button
            type="button"
            onClick={() => openChat(from.id)}
            className="mb-3 -ml-2 inline-flex min-h-11 max-w-full items-center gap-1 rounded-full px-3 text-[13px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:min-h-7 sm:px-2"
            data-peek-back=""
          >
            <span aria-hidden>←</span>
            <span className="truncate">Back to {from.displayTitle}</span>
          </button>
        )}
        <header ref={heroRef} className="flex flex-col items-center pt-2 pb-2 text-center" data-peek-hero={name}>
          <div className="relative flex items-center justify-center">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -inset-4 rounded-full blur-xl"
              style={{
                background: `radial-gradient(circle, color-mix(in oklab, ${botTint} ${hasRoleTint ? "28%" : "18%"}, transparent) 0%, transparent 72%)`,
              }}
            />
            <div
              className="relative flex items-center justify-center rounded-full p-1.5"
              style={{
                backgroundColor: `color-mix(in oklab, ${botTint} ${hasRoleTint ? "8%" : "5%"}, var(--background))`,
                boxShadow: `0 0 0 2px color-mix(in oklab, ${botTint} ${hasRoleTint ? "38%" : "22%"}, transparent), 0 12px 30px -12px color-mix(in oklab, ${botTint} ${hasRoleTint ? "42%" : "24%"}, transparent)`,
              }}
            >
              {trial && isDefaultChief(isChiefPage, customAvatar, look) ? <PearlChief size={112} mood={dot.tone} /> : <ActivityAvatar thread={current}
                name={name}
                lead={isChiefPage}
                dot={dot}
                size={136}
                eyeColor={look?.eyeColor} shape={look?.shape ?? null} eyes={look?.eyes ?? null}
                color={look?.color ?? null}
                avatar={customAvatar?.dataUrl ?? null}
                avatarStill={customAvatar?.stillDataUrl ?? null}
              />}
            </div>
          </div>
          <h1 className="mt-4 max-w-full break-words text-2xl leading-8 font-semibold tracking-tight">{displayName}</h1>
          <p className="mt-1 max-w-[460px] text-[13px] leading-5 text-muted-foreground">
            <span aria-hidden="true" className="mr-1.5 inline-block size-2 -translate-y-px rounded-full align-middle" style={{ backgroundColor: dot.color }} />
            {current ? `${dot.label} · ${active.length} open thread${active.length === 1 ? "" : "s"}` : "Free right now"}
            {description ? ` · ${description}` : ""}
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
            {!trial && !isChiefPage && canStartChat && from && <button type="button" className={`${heroPill} ${pressClass} bg-foreground text-background hover:opacity-90`} title={from.displayTitle} onClick={() => openChat(from.id)}>Open chat</button>}
            {canStartChat && (
              <button type="button" className={`${heroPill} ${pressClass} bg-accent/40 ring-1 ring-border hover:bg-accent`} onClick={() => name && homes.startTask(name)} data-new-chat="">
                <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round"><path d="M8 3.25v9.5M3.25 8h9.5" /></svg>
                {isChiefPage ? "New chat" : "New task"}
              </button>
            )}
            {canStartChat && !isChiefPage ? (
              <button type="button" className={`${heroPill} ${pressClass} bg-foreground text-background hover:opacity-90`} disabled={names.data === undefined && !active.length} title={latestChat?.displayTitle} onClick={() => name && homes.open(name, active)} data-main-chat="">
                <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M2.75 7.75c0-2.6 2.35-4.75 5.25-4.75s5.25 2.15 5.25 4.75-2.35 4.75-5.25 4.75c-.78 0-1.52-.15-2.18-.42L3 13l.62-2.25a4.4 4.4 0 0 1-.87-3Z" /></svg>
                Main chat
              </button>
            ) : (
              <button type="button" className={`${heroPill} ${pressClass} bg-foreground text-background hover:opacity-90`} disabled={!chatTarget} title={chatTarget?.displayTitle} onClick={() => chatTarget && openChat(chatTarget.id)}>
                <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M2.75 7.75c0-2.6 2.35-4.75 5.25-4.75s5.25 2.15 5.25 4.75-2.35 4.75-5.25 4.75c-.78 0-1.52-.15-2.18-.42L3 13l.62-2.25a4.4 4.4 0 0 1-.87-3Z" /></svg>
                Open chat
              </button>
            )}
          </div>
        </header>

        <section className="mt-6" data-bot-settings="" aria-label="Bot settings">
          <details><summary><RowIcon d={ICONS.pencil} />Name and role</summary><BotProfileEditor key={name} name={name} /></details>
          {roleLook && <details><summary><RowIcon d={ICONS.sparkle} />Skills</summary>
            <RoleSkillsSection key={name + ":" + roleIdentity(roleLook)} role={name} expectedRoleId={roleIdentity(roleLook)} />
          </details>}
          {(roleLook || isChiefPage) && <BotAutomations key={`automations:${name}`} role={name} displayName={displayName} icon={<RowIcon d={ICONS.clock} />}
            chats={automationChats} openChat={openChat} startChat={() => homes.startMain(name)} />}
          <details><summary><RowIcon d={ICONS.face} />Change avatar</summary>{(roles.names.includes(name) || isChiefPage) && <RoleAvatarPicker role={name} eyeColor={look?.eyeColor} shape={look?.shape ?? null} eyes={look?.eyes ?? null} color={look?.color ?? null} />}</details>
          {!trial && <WallpaperSettings key={name} name={name} icon={<RowIcon d={ICONS.photo} />} />}
          {isChiefPage && <details>
            <summary><RowIcon d={ICONS.sliders} />Automatic approvals</summary>
            <AutonomyDial />
          </details>}
          <details data-bot-advanced="" onToggle={(event) => { if (event.currentTarget.open) setAdvancedOpened(true); }}><summary><RowIcon d={ICONS.sliders} />Advanced</summary>
            {advancedOpened && isChiefPage && (
              <div className="grid min-w-0 gap-3 px-2 py-3">
                <ShowStepsSwitch role="Chief" />
              </div>
            )}
            {advancedOpened && !isChiefPage && roleLook && roles.loaded && (
              <BotDefaults key={
                roleIdentity(roleLook)} role={name} expectedRoleId={roleIdentity(roleLook)} execution={roleLook.execution}
                titanPrivate={"effectiveTitanPrivate" in roleLook && typeof roleLook.effectiveTitanPrivate === "boolean" ? roleLook.effectiveTitanPrivate : roleLook.titanPrivate ?? false} />
            )}
            <BotColorSection name={name} />
            {(roles.names.includes(name) || isChiefPage) && <BotLookSection key={name} name={name} eyeColor={look?.eyeColor} shape={look?.shape} eyes={look?.eyes} color={look?.color} />}
            {isChiefPage && !trial && (
              <section className="px-3 pt-3" data-settings-activity="" aria-labelledby="settings-activity">
              <h3 id="settings-activity" className="m-0 text-[13px] font-medium">Activity</h3>
              <p className="m-0 mt-1 text-xs text-muted-foreground">The Chief's helpers, anything that needs you, and its earlier chats from model switches.</p>
              <button type="button" onClick={() => navigate.toPluginPanel(CHIEF_ACTIVITY_PATH)} className={`${pill} mt-2 min-h-11 ring-1 ring-border hover:bg-accent sm:min-h-8`}>Open activity</button>
              </section>
            )}
            {isChiefPage && trial && <button type="button" onClick={() => navigate.toPluginPanel(CHIEF_ACTIVITY_PATH)} className={`${pill} mt-3 min-h-11 ring-1 ring-border hover:bg-accent`}>Activity and earlier chats</button>}
          </details>
          {(simple.data?.on || trial) && !isChiefPage && roleLook && botId && !roleLook.isCoordinator &&
            <DeleteBot key={botId} role={roleLook.name} expectedRoleId={botId}
              displayName={displayName} onDeleted={() => navigate.toPluginPanel(CHIEF_VIEW_PATH)} />}
        </section>

        <details data-hotz-history="" className={trial ? undefined : "mt-4 rounded-[20px] bg-accent/40 px-3 py-1"}>
        <summary className="cursor-pointer rounded-xl px-3 py-4 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring">Chat history</summary>
        <section className="mt-6" data-peek-section="current" aria-label="Now">
          <h2 className="mb-2 text-[13px] leading-[18px] font-medium text-muted-foreground">Now</h2>
          {current ? (
            <button
              type="button"
              onClick={() => navigate.toThread(current.id)}
              className="block w-full rounded-[20px] bg-background px-4 pt-3 pb-3.5 text-left ring-[0.5px] ring-foreground/10 outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: dot.color }} />
                {dot.label}
                <span className="ml-auto">{relativeTime(current.updatedAt, now)}</span>
              </span>
              <span className="mt-1 block text-[15px] leading-[22px] font-medium">{current.displayTitle}</span>
              <span className="mt-0.5 block text-sm leading-5 text-muted-foreground">{lineFor(current, entry, false, details.isLoading)}</span>
            </button>
          ) : (
            <div className="rounded-[20px] px-4 pt-3 pb-3.5 ring-[0.5px] ring-foreground/10">
              <p className="text-sm leading-5 text-muted-foreground">Nothing assigned right now. Start a chat to talk to {displayName} directly, or ask the Chief to give it a task.</p>
              {chiefId && (
                <button type="button" className={`${pill} mt-3 ring-1 ring-border hover:bg-accent`} onClick={() => navigate.toThread(chiefId)}>
                  Message Chief
                </button>
              )}
            </div>
          )}
        </section>

        {results.length > 0 && (
          <section className="mt-6" data-peek-section="results" aria-label="Recent results">
            <h2 className="mb-2 text-[13px] leading-[18px] font-medium text-muted-foreground">Recent results</h2>
            <ul className="m-0 list-none space-y-1.5 p-0">
              {results.map((row) => (
                <li key={row.threadId}>
                  <button
                    type="button"
                    onClick={() => navigate.toThread(row.threadId)}
                    className="block w-full rounded-[14px] px-3 py-2.5 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="block truncate text-sm leading-5">{row.summary}</span>
                    <span className="block truncate text-xs leading-4 text-muted-foreground">{row.title} · {relativeTime(row.updatedAt, now)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="mt-6" data-peek-section="threads" aria-label={`${name}'s threads`}>
          <h2 className="mb-2 text-[13px] leading-[18px] font-medium text-muted-foreground">Threads</h2>
          {!isChiefPage && <MainChatNotice role={name} title={titleOf} />}
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{history.data ? "No threads yet." : "Loading…"}</p>
          ) : (
            <>
              {activeRows.length === 0 && <p className="px-3 text-sm text-muted-foreground">No active chats.</p>}
              <ul className="m-0 list-none p-0">
                {activeRows.map((row) => chatRow(row, false))}
              </ul>
              {archivedRows.length > 0 && (
                <details className="mt-3" data-archived-chats="">
                  <summary className="cursor-pointer rounded-lg px-3 py-2 text-[13px] text-muted-foreground outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring">Archived chats ({archivedRows.length})</summary>
                  <ul className="m-0 list-none p-0">
                    {archivedRows.map((row) => chatRow(row, true))}
                  </ul>
                </details>
              )}
            </>
          )}
        </section>

        </details>

      </div>
    </div>
  );
}

/** The title bar shows the agent's name instead of "Agent". */
export function AgentPeekTitle({ subPath }: { subPath: string }) {
  const profiles = useBotProfiles();
  return <span className="truncate font-medium">{profiles.displayName(agentFromSubPath(subPath) ?? "Bot")}</span>;
}

/**
 * The role's personal skills. Threads started into the role, or assigned to
 * it, are told about these and where to read them.
 */
export function RoleSkillsSection({ role, expectedRoleId }: { role: string; expectedRoleId: string }) {
  const query = useRpcQuery({ contract: roleSkillsContract, method: "listRoleSkills", input: { role } });
  const add = useRpcMutation({ contract: roleSkillsContract, method: "addRoleSkill" });
  const remove = useRpcMutation({ contract: roleSkillsContract, method: "removeRoleSkill" });
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const skills = query.data ?? [];
  const [failedRemoval, setFailedRemoval] = useState<string | null>(null);
  const busy = remove.isPending || add.isPending || !query.data || !!query.error;

  async function removeSkill(name: string) {
    if (busy) return;
    setError(null);
    setFailedRemoval(null);
    try {
      await remove.mutate({ role, name, expectedRoleId });
      void query.refetch();
    } catch {
      setFailedRemoval(name);
    }
  }

  async function submit() {
    const skill = value.trim();
    if (!skill || busy) return;
    setError(null);
    try {
      await add.mutate({ role, skill, expectedRoleId });
      setValue((current) => current.trim() === skill ? "" : current);
      void query.refetch();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't add that skill.");
    }
  }

  return (
    <section className="mt-6" data-peek-section="skills" aria-label={`${role}'s skills`}>
      <h2 className="mb-2 text-[13px] leading-[18px] font-medium text-muted-foreground">Skills</h2>
      {query.error && <p role="alert" className="text-xs text-destructive">
        Couldn’t load skills. <button type="button" className={`${pill} min-h-11`} onClick={() => void query.refetch()}>Retry</button>
      </p>}
      {skills.length > 0 ? (
        <ul className="m-0 mb-2 list-none space-y-1 p-0">
          {skills.map((skill) => (
            <li key={skill.name} className="flex min-w-0 items-start gap-2 rounded-[14px] px-3 py-2 ring-[0.5px] ring-foreground/10" data-role-skill={skill.name}>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm leading-5 font-medium">{skill.name}</p>
                <p className="line-clamp-2 text-xs leading-4 text-muted-foreground">{skill.description || "No description"}</p>
                <details className="text-xs text-muted-foreground">
                  <summary className="min-h-11 cursor-pointer py-3">File path</summary>
                  <p className="break-all font-mono">{skill.path}</p>
                </details>
                {failedRemoval === skill.name && <p role="alert" className="text-xs text-destructive">Couldn’t remove this skill.</p>}
              </div>
              <button
                type="button"
                aria-label={`${failedRemoval === skill.name ? "Retry removing" : "Remove"} ${skill.name} from ${role}`}
                disabled={busy}
                onClick={() => void removeSkill(skill.name)}
                className="min-h-11 shrink-0 rounded-full px-2.5 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                {failedRemoval === skill.name ? "Retry" : "Remove"}
              </button>
            </li>
          ))}
        </ul>
      ) : query.error ? null : (
        <p className="mb-2 text-sm text-muted-foreground">{query.data ? `${role} has no skills yet.` : "Loading…"}</p>
      )}
      <form className="flex gap-1.5" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="Skill name or path to SKILL.md"
          aria-label={`Add a skill to ${role}`}
          className="min-h-11 min-w-0 flex-1 rounded-full bg-transparent px-3 text-[13px] ring-1 ring-border outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
        <button type="submit" disabled={!value.trim() || busy} className="min-h-11 shrink-0 rounded-full bg-foreground px-3.5 text-[13px] font-medium text-background outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
          {add.isPending ? "Adding…" : "Add"}
        </button>
      </form>
      {error && <p className="mt-1.5 text-xs text-destructive" role="alert">{error}</p>}
      <p className="mt-1.5 text-[11px] leading-4 text-muted-foreground">New chats get these skills. Adding the same name replaces its link.</p>
    </section>
  );
}
