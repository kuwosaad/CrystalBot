import { SitePreview } from "./src/activity/site-preview";
import { MessageHandoffs } from "./src/team/bot-handoffs-app";
import { useQuestionStatus } from "./src/decisions/manual-ask-card";
import { hasSavedQuestion } from "./src/decisions/live-asks";
import { registerChiefLaunch } from "./src/chief/chief-launch-app";
import { registerRunningAgentsWidget } from "./src/activity/running-agents-widget";
import { activeScopeStore } from "./src/activity/running-progress-contract";
import { useBotProfiles } from "./src/bots/bot-profile-app";
import { classicQueue } from "./src/interface/classic-queue";
import { ComposerStop } from "./src/chat/composer-stop";
import { ComposerAction } from "./src/chat/composer-action";
import { SkillPicker } from "./src/chat/skills/skill-picker";
import { ChatControls } from "./src/chat/chat-controls";
import { createPortal } from "react-dom";
import { SidebarGlass } from "./src/interface/classic-glass";
import {
  definePluginApp,
  experimental_Icon as Icon,
  experimental_ThreadActionsContextMenu as ThreadContextMenu,
  experimental_ThreadActionsMenu as ThreadMenu,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_resolveThreadStatus as resolveThreadStatus,
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useSdk,
  useSidebarThreadDraft,
  useSidebarThreadRowStatus,
  useSidebarThreadShortcut,
  type PluginSidebarThread,
  type PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  dateBucketFor,
  dateBuckets,
  groupThreads,
  isRunning,
  relativeTime,
  rollupLabel,
  statusBadge,
  type BrowseFolder,
  type DateBucket,
  type GroupedThreads,
} from "./src/chat/thread-groups";
import { ColorKeysContext, ProjectColorPicker, useProjectColors } from "./src/appearance/project-colors-app";
import { sectionColorKey, type ProjectColor } from "./src/appearance/project-colors";
import { PARENT_CHAT_PATH, parentThreadContract } from "./src/team/parent-threads";
import { ParentChatPage } from "./src/team/parent-chat-app";
import { ParentBoardBanner } from "./src/team/parent-board-app";
import { AskCardsBanner } from "./src/chat/ask-cards-app";
import { LearningCardBanner } from "./src/memory/learning-card-app";
import { deferred, SimpleSidebarTools } from "./src/interface/simple-sidebar-tools";
import { BuiltInFocus } from "./src/interface/built-in-focus";
import { BuiltInGlass } from "./src/appearance/built-in-glass";
import { SimpleRoster, TeamNameEditor, deriveRoster, requestTeamNameEdit, useLineage, useRoleContinuations, useRoles, useSimpleMode, useTeamMenu, useTeamNames } from "./src/interface/simple-mode-app";
import { agentNameFor, teamContract } from "./src/team/team";
import { AgentResultCard, RESULT_CARD_DIRECTIVE } from "./src/activity/result-cards-app";
import { BotMentionsBanner } from "./src/bots/bot-mentions-app";
import { BotMentionIconSync, registerBotMentionIcons } from "./src/bots/bot-mentions-icons";
import { registerResultPanel } from "./src/activity/result-panel-app";
import { loadWallpaperStyle } from "./src/appearance/wallpaper-app";
import { PEEK_PATH } from "./src/bots/role-page-nav";
import { ROLE_CHAT_PATH } from "./src/bots/role-chat";
import { registerRolePageNav } from "./src/bots/role-page-nav";
import { registerChatView, useCoordinator } from "./src/chat/chat-view-app";
import { registerAskChief } from "./src/chief/ask-chief-app";
import { registerModelRoute } from "./src/routing/model-route-app";
import { registerChiefActivity } from "./src/chief/chief-activity-app";
import { registerChatMenu } from "./src/chat/chat-menu-app";
import { ChatBubblesBridge } from "./src/chat/chat-bubbles-app";
import { TextScaleBridge } from "./src/appearance/text-scale-app";
import { registerBotHeader } from "./src/bots/bot-header-app";
import { useRecentVisits } from "./src/activity/recent-visits";
import { useUiState } from "./src/interface/ui-state";
import { MESSAGE_SEARCH_MIN_LENGTH, useMessageSearch } from "./src/chat/message-search";
import { usePageVisible, useSlashShortcut } from "./src/interface/ui-shared";
import { useSharedNullRpcQuery } from "./src/interface/shared-rpc-query";

import { useHotzTrial, withTrialRecovery } from "./src/interface/hotz-trial-app";

type ColorForThread = (thread: PluginSidebarThread) => ProjectColor;

const loadingNote = (text: string) => <p className="p-5 text-sm text-muted-foreground" role="status">{text}</p>;
const failedNote = (retry: () => void) => <div className="p-5 text-sm text-muted-foreground" role="alert">
  Couldn’t load this page. Check your connection.
  <button type="button" className="ml-2 min-h-11 rounded-full px-3 font-medium ring-1 ring-border" onClick={retry}>Try again</button>
</div>;
// The bot page and its header title come from one download, so they recover together.
const peekDownload = new Set<() => void>();
// Both pages draw wallpaper, so their sheet arrives with them and nothing restyles after paint.
const AgentPeekPage = deferred(async () => (await Promise.all([import("./src/interface/agent-peek-app"), loadWallpaperStyle()]))[0].AgentPeekPage,
  loadingNote("Loading bot…"), failedNote, peekDownload);
const RoleChatPage = deferred(async () => (await Promise.all([import("./src/bots/role-chat-app"), loadWallpaperStyle()]))[0].RoleChatPage,
  loadingNote("Loading bot…"), failedNote);
const botTitle = <span className="truncate font-medium">Bot</span>;
const AgentPeekTitle = deferred(async () => (await import("./src/interface/agent-peek-app")).AgentPeekTitle, botTitle, () => botTitle, peekDownload);

const headingClass = "text-[11px] font-semibold uppercase tracking-wide text-muted-foreground";
const countClass = "text-[11px] tabular-nums text-muted-foreground";
const listClass = "m-0 list-none p-0";
const noteClass = "px-2 py-1 text-xs text-muted-foreground";
const smallButtonClass = "ml-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring";
const needsYouPattern = /\bneeds? you\b/;
const previewCount = 5;
const bucketPageSize = 20;
/** Folders this small read fine as one list; date headings would only add noise. */
const flatFolderLimit = 8;

interface RowContext {
  activeThreadId: string | null;
  getColor: ColorForThread;
  onNavigate: () => void;
  now: number;
}

interface HelperToggle {
  count: number;
  running: number;
  /** Every helper is on screen, so a click hides them. */
  open: boolean;
  onToggle: () => void;
}

interface RowProps extends RowContext {
  thread: PluginSidebarThread;
  context?: string;
  badge?: string;
  snippet?: string;
  timeAt?: number;
  nested?: boolean;
  helpers?: HelperToggle;
  isParent?: boolean;
}

function ThreadRow({ thread, context, badge, snippet, timeAt, nested, helpers, isParent, activeThreadId, getColor, onNavigate, now }: RowProps) {
  const navigate = useBbNavigate();
  const shortcut = useSidebarThreadShortcut(thread.id);
  const { hasUnsubmittedDraft } = useSidebarThreadDraft(thread.id);
  const rowStatus = useSidebarThreadRowStatus(thread.id);
  const status = resolveThreadStatus({ thread, hiddenThreads: [], hasUnsubmittedDraft, rowStatus });
  const color = getColor(thread);
  const active = thread.id === activeThreadId;
  // The ⋯ button only shows on hover. While its menu is open the pointer is
  // over the menu, not the row, so keep the button (the menu's anchor) shown;
  // hiding it closes the menu as soon as the mouse moves toward the items.
  const [menuOpen, setMenuOpen] = useState(false);
  const shownBadge = badge ?? statusBadge(thread);
  const urgent = shownBadge === "Failed" || shownBadge === "Needs input" || shownBadge === "Helper needs input" || needsYouPattern.test(shownBadge ?? "");
  const time = relativeTime(timeAt ?? thread.updatedAt, now);
  const label = [thread.displayTitle, isParent ? "Parent thread" : undefined, context, shownBadge ?? status.label, time === "now" ? "active now" : `${time} ago`]
    .filter(Boolean).join(", ");

  return (
    <li>
      <ThreadContextMenu thread={thread}>
        <div
          className={`group/row flex min-w-0 items-center rounded-md hover:bg-sidebar-accent data-[active=true]:bg-sidebar-accent data-[active=true]:text-sidebar-accent-foreground ${menuOpen ? "bg-sidebar-accent" : ""} ${nested ? "ml-4" : ""}`}
          data-active={active}
          data-menu-open={menuOpen || undefined}
        >
          <a
            href={thread.href}
            aria-label={label}
            aria-current={active ? "page" : undefined}
            aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
            data-sidebar-thread-shortcut-target=""
            data-sidebar-thread-id={thread.id}
            className={`relative flex min-w-0 flex-1 items-center gap-2 rounded-md pl-3 pr-2 outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring ${nested ? "py-1 text-[13px]" : "py-1.5 text-sm"}`}
            title={thread.displayTitle}
            onClick={(event) => {
              if (event.defaultPrevented || event.button !== 0 || event.shiftKey || event.altKey) return;
              event.preventDefault();
              navigate.toThread(thread.id, event.metaKey || event.ctrlKey ? { split: true } : undefined);
              onNavigate();
            }}
          >
            <span
              className={`absolute inset-y-1.5 left-0 rounded-full ${nested ? "w-px opacity-60" : "w-0.5"}`}
              data-project-accent=""
              style={{ backgroundColor: color.accent }}
              aria-hidden
            />
            {!hasSavedQuestion(thread) && (status.indicator !== "none" || status.rowStatus !== null) && (
              <span className="flex size-4 shrink-0 items-center justify-center">
                <ThreadStatusGlyph indicator={status.indicator} rowStatus={status.rowStatus} size="compact" />
              </span>
            )}
            {isParent && (
              <span className="flex size-4 shrink-0 items-center justify-center" title="Parent thread" data-parent-thread="">
                <Icon name="ListTodo" className="size-4" style={{ color: color.accent }} aria-hidden />
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className={`block truncate ${isParent ? "font-medium" : ""}`}>{thread.displayTitle}</span>
              {context && (
                <span className={`block truncate text-xs ${needsYouPattern.test(context) ? "font-medium text-destructive" : "text-muted-foreground"}`}>{context}</span>
              )}
              {snippet && <span className="block truncate text-xs italic text-muted-foreground">{snippet}</span>}
            </span>
            {shownBadge && (
              <span
                className={`shrink-0 rounded px-1 py-0.5 text-[10px] font-medium ${urgent ? "text-destructive" : "text-sidebar-foreground/80"}`}
                style={{ backgroundColor: urgent ? "color-mix(in srgb, var(--destructive) 14%, transparent)" : color.surface }}
              >
                {shownBadge}
              </span>
            )}
            {shortcut ? (
              <kbd aria-hidden className="shrink-0 rounded border border-sidebar-border px-1 text-xs">
                {shortcut.label}
              </kbd>
            ) : (
              <span aria-hidden className={`shrink-0 text-[10px] tabular-nums text-muted-foreground pointer-fine:group-hover/row:hidden pointer-fine:group-focus-within/row:hidden ${menuOpen ? "hidden" : ""}`}>
                {time}
              </span>
            )}
          </a>
          {helpers && helpers.count > 0 && (
            <button
              type="button"
              aria-expanded={helpers.open}
              aria-label={`${helpers.open ? "Hide" : "Show"} ${helpers.count} helper chat${helpers.count === 1 ? "" : "s"} for ${thread.displayTitle}`}
              title={`${helpers.count} helper chat${helpers.count === 1 ? "" : "s"}${helpers.running ? `, ${helpers.running} running` : ""}`}
              onClick={helpers.onToggle}
              className="flex h-7 min-w-8 shrink-0 items-center justify-center gap-0.5 rounded-md px-1.5 text-[10px] pointer-coarse:h-11 pointer-coarse:min-w-11 tabular-nums text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
            >
              <Icon name={helpers.open ? "ChevronDown" : "ChevronRight"} className="size-3" aria-hidden />
              {helpers.running > 0 ? `${helpers.running}/${helpers.count}` : helpers.count}
            </button>
          )}
          <ThreadMenu
            thread={thread}
            align="end"
            onOpenChange={setMenuOpen}
            trigger={(props) => (
              <button
                {...props}
                type="button"
                aria-label={`Actions for ${thread.displayTitle}`}
                className={`${props.className ?? ""} mr-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring ${menuOpen ? "" : "pointer-fine:hidden pointer-fine:group-hover/row:flex pointer-fine:group-focus-within/row:flex"}`}
              >
                <Icon name="MoreHorizontal" className="size-4" aria-hidden />
              </button>
            )}
          />
        </div>
      </ThreadContextMenu>
    </li>
  );
}

interface TreeProps extends RowContext {
  grouped: GroupedThreads;
  openHelpers: ReadonlySet<string>;
  closedHelpers: ReadonlySet<string>;
  onSetHelpers: (rootId: string, shown: "all" | "none") => void;
  parentThreadIds: ReadonlySet<string>;
  contextForThread?: (thread: PluginSidebarThread) => string | undefined;
  badgeForThread?: (thread: PluginSidebarThread) => string | undefined;
}

/** A top-level chat with its helper chats folded underneath it. */
function ThreadTree({ thread, grouped, openHelpers, closedHelpers, onSetHelpers, parentThreadIds, contextForThread, badgeForThread, ...row }: TreeProps & { thread: PluginSidebarThread }) {
  const helpers = grouped.helperGroups.get(thread.id);
  // By default busy helpers show on their own. The toggle then either reveals
  // the rest or, when everything is already showing, hides them all, so each
  // click visibly changes the list.
  const shown = !helpers ? [] : openHelpers.has(thread.id) ? helpers.all : helpers.all.filter((helper) =>
    helper.id === row.activeThreadId || (!closedHelpers.has(thread.id) && helpers.hot.includes(helper)));
  const open = helpers !== undefined && shown.length === helpers.all.length;
  return (
    <>
      <ThreadRow
        thread={thread}
        context={contextForThread?.(thread)}
        badge={badgeForThread?.(thread)}
        timeAt={grouped.treeActivityAt.get(thread.id)}
        helpers={helpers && { count: helpers.all.length, running: helpers.running, open, onToggle: () => onSetHelpers(thread.id, open ? "none" : "all") }}
        isParent={parentThreadIds.has(thread.id)}
        {...row}
      />
      {shown.map((helper) => (
        <ThreadRow key={helper.id} thread={helper} nested badge={isRunning(helper) ? undefined : statusBadge(helper)} {...row} />
      ))}
    </>
  );
}

function ThreadTrees({ threads, ...tree }: TreeProps & { threads: readonly PluginSidebarThread[] }) {
  return (
    <ul className={listClass}>
      {threads.map((thread) => <ThreadTree key={thread.id} thread={thread} {...tree} />)}
    </ul>
  );
}

function SidebarSection({ title, trailing, headerClass = "px-2", children }: {
  title: string;
  trailing?: ReactNode;
  headerClass?: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="px-2 pt-3">
      <div className={`flex items-center justify-between gap-2 pb-1 ${headerClass}`}>
        <h2 id={headingId} className={headingClass}>{title}</h2>
        {trailing}
      </div>
      {children}
    </section>
  );
}

function CollapsibleSection({ title, count, beforeList, children }: {
  title: string;
  count?: number;
  beforeList?: ReactNode;
  children: ReactNode;
}) {
  const headingId = useId();
  const listId = useId();
  const [open, setOpen] = useState(false);
  return (
    <section aria-labelledby={headingId} className="px-2 pt-3">
      <div className="flex items-center gap-1 px-2 pb-1">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3 text-muted-foreground" aria-hidden />
          <h2 id={headingId} className={headingClass}>{title}</h2>
        </button>
        {count !== undefined && <span className={countClass}>{count || ""}</span>}
      </div>
      {beforeList}
      <div id={listId} hidden={!open}>{open && children}</div>
    </section>
  );
}

function ActivitySection({ title, threads, emptyMessage, ...tree }: TreeProps & {
  title: string;
  threads: readonly PluginSidebarThread[];
  emptyMessage?: string;
}) {
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  if (threads.length === 0 && !emptyMessage) return null;
  const remaining = Math.max(0, threads.length - previewCount);
  return (
    <SidebarSection title={title} trailing={<span className={countClass}>{threads.length || ""}</span>}>
      {threads.length > 0 ? (
        <div id={listId}>
          <ThreadTrees threads={expanded ? threads : threads.slice(0, previewCount)} {...tree} />
          {remaining > 0 && (
            <button type="button" aria-expanded={expanded} aria-controls={listId} className={smallButtonClass} onClick={() => setExpanded(!expanded)}>
              {expanded ? "Show less" : `Show ${remaining} more`}
            </button>
          )}
        </div>
      ) : <p id={listId} className={noteClass} role="status">{emptyMessage}</p>}
    </SidebarSection>
  );
}

function DateBucketList({ folderKey, bucket, label, threads, open, onToggle, ...tree }: TreeProps & {
  folderKey: string;
  bucket: DateBucket;
  label: string;
  threads: readonly PluginSidebarThread[];
  open: boolean;
  onToggle: () => void;
}) {
  const listId = useId();
  const [limit, setLimit] = useState(bucketPageSize);
  const remaining = Math.max(0, threads.length - limit);
  return (
    <div data-bucket={`${folderKey}|${bucket}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={onToggle}
        className="flex w-full items-center gap-1 rounded-md px-2 pt-1.5 pb-0.5 text-left text-[10px] font-medium uppercase tracking-wide text-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
      >
        <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3" aria-hidden />
        <span>{label}</span>
        <span className="tabular-nums">· {threads.length}</span>
      </button>
      <div id={listId} hidden={!open}>
        {open && (
          <>
            <ThreadTrees threads={threads.slice(0, limit)} {...tree} />
            {remaining > 0 && (
              <button type="button" className={smallButtonClass} onClick={() => setLimit((value) => value + bucketPageSize)}>
                Show next {Math.min(bucketPageSize, remaining)}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Directory({ folder, getProjectColor, open, onToggle, toggledBuckets, onToggleBucket, ...tree }: TreeProps & {
  folder: BrowseFolder;
  getProjectColor: (colorKey: string) => ProjectColor;
  open: boolean;
  onToggle: () => void;
  toggledBuckets: ReadonlySet<string>;
  onToggleBucket: (key: string) => void;
}) {
  const listId = useId();
  const navigate = useBbNavigate();
  const composeLabel = `New chat in ${folder.name}`;
  const colorKey = folder.kind === "section" ? sectionColorKey(folder.id) : folder.id;
  const color = getProjectColor(colorKey);
  const containsActive = (threads: readonly PluginSidebarThread[]) =>
    tree.activeThreadId !== null && threads.some((thread) =>
      thread.id === tree.activeThreadId || tree.grouped.parentById.get(tree.activeThreadId!)?.id === thread.id);
  const activeInside = containsActive(folder.threads);

  const buckets = useMemo(() => {
    const byBucket = new Map<DateBucket, PluginSidebarThread[]>();
    for (const thread of folder.threads) {
      const bucket = dateBucketFor(tree.grouped.treeActivityAt.get(thread.id) ?? thread.updatedAt, tree.now);
      const list = byBucket.get(bucket) ?? [];
      list.push(thread);
      byBucket.set(bucket, list);
    }
    return dateBuckets.filter(({ key }) => byBucket.has(key)).map((bucket) => ({ ...bucket, threads: byBucket.get(bucket.key)! }));
  }, [folder.threads, tree.grouped.treeActivityAt, tree.now]);

  function openComposer() {
    tree.onNavigate();
    navigate.toCompose({
      ...(folder.kind === "project" ? { projectId: folder.id } : {}),
      placement: { sectionId: folder.kind === "section" ? folder.id : null, pinned: false },
      focusPrompt: true,
    });
  }
  function header(colorControl?: ReactNode) {
    return (
      <div className="flex min-w-0 items-center gap-0.5">
        <button
          type="button"
          aria-label={folder.name}
          aria-expanded={open}
          aria-controls={listId}
          title={folder.name}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <Icon name={open ? "FolderOpen" : "Folder"} className="size-4 shrink-0" style={{ color: color.accent }} aria-hidden />
          <span className={`min-w-0 flex-1 truncate ${activeInside && !open ? "font-medium" : ""}`}>{folder.name}</span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{folder.threads.length}</span>
        </button>
        {colorControl}
        <button
          type="button"
          aria-label={composeLabel}
          title={composeLabel}
          onClick={openComposer}
          className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring pointer-coarse:size-11"
        >
          <Icon name="Edit" className="size-4" aria-hidden />
        </button>
      </div>
    );
  }
  return (
    <li>
      <ProjectColorPicker colorKey={colorKey} name={folder.name}>{header}</ProjectColorPicker>
      <div id={listId} className="pl-5" hidden={!open}>
        {open && (folder.threads.length === 0 ? <p className={noteClass}>No chats</p> :
          folder.threads.length <= flatFolderLimit ? <ThreadTrees threads={folder.threads} {...tree} /> :
            buckets.map((bucket) => {
              const key =
                `${folder.key}|${bucket.key}`;
              const bucketOpen = (bucket.openByDefault || containsActive(bucket.threads)) !== toggledBuckets.has(key);
              return (
                <DateBucketList
                  key={bucket.key}
                  folderKey={folder.key}
                  bucket={bucket.key}
                  label={bucket.label}
                  threads={bucket.threads}
                  open={bucketOpen}
                  onToggle={() => onToggleBucket(key)}
                  {...tree}
                />
              );
            }))}
      </div>
    </li>
  );
}

function StaleSection({ threads, ...tree }: TreeProps & { threads: readonly PluginSidebarThread[] }) {
  const sdk = useSdk();
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<{ done: number; failed: number; total: number } | null>(null);
  const busy = progress !== null && progress.done + progress.failed < progress.total;
  if (threads.length === 0 && !progress) return null;

  async function archiveAll() {
    setConfirming(false);
    const targets = [...threads];
    let done = 0;
    let failed = 0;
    setProgress({ done, failed, total: targets.length });
    for (const thread of targets) {
      try {
        await sdk.threads.archive({ threadId: thread.id });
        done += 1;
      } catch {
        failed += 1;
      }
      setProgress({ done, failed, total: targets.length });
    }
  }

  return (
    <CollapsibleSection
      title="Stale · 2+ weeks quiet"
      count={threads.length}
      beforeList={(
        <div className="px-2 pb-1">
          {progress && (
            <p className={noteClass} role="status">
              {busy ? `Archiving ${progress.done + progress.failed + 1} of ${progress.total}…`
                : `Archived ${progress.done} chat${progress.done === 1 ? "" : "s"}${progress.failed ? `, ${progress.failed} couldn’t be archived` : ""}. Restore them from Archived below.`}
            </p>
          )}
          {threads.length > 0 && !busy && (confirming ? (
            <div className="flex flex-wrap items-center gap-1 rounded-md border border-sidebar-border p-1.5 text-xs" role="group" aria-label="Confirm archive">
              <span className="w-full px-1 pb-1">Archive {threads.length} stale chat{threads.length === 1 ? "" : "s"} and their helpers? You can restore them later.</span>
              <button type="button" className="rounded-md bg-destructive/15 px-2 py-1 font-medium text-destructive outline-none hover:bg-destructive/25 focus-visible:ring-2 focus-visible:ring-sidebar-ring" onClick={() => void archiveAll()}>
                Archive {threads.length}
              </button>
              <button type="button" className="rounded-md px-2 py-1 text-muted-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring" onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </div>
          ) : (
            <button type="button" className="rounded-md px-2 py-1 text-xs text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring" onClick={() => setConfirming(true)}>
              Archive all stale…
            </button>
          ))}
        </div>
      )}
    >
      <ThreadTrees threads={threads} contextForThread={(thread) => tree.grouped.threadContexts.get(thread.id)} {...tree} />
    </CollapsibleSection>
  );
}

function ArchivedList({ getColor, onNavigate, now, activeThreadId }: RowContext) {
  const sdk = useSdk();
  const archived = useSidebarThreads({ experimental_lifecycles: ["archived"] });
  const [restoring, setRestoring] = useState<ReadonlySet<string>>(() => new Set());
  const [limit, setLimit] = useState(20);
  const navigate = useBbNavigate();
  const rows = useMemo(() => {
    const ids = new Set(archived.threads.map((thread) => thread.id));
    return archived.threads
      .filter((thread) => thread.isArchived && !thread.isHidden && (thread.parentThreadId === null || !ids.has(thread.parentThreadId)))
      .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
  }, [archived.threads]);
  const paging = archived.experimental_archived;

  async function restore(threadId: string) {
    setRestoring((current) => new Set(current).add(threadId));
    try {
      await sdk.threads.unarchive({ threadId });
    } finally {
      setRestoring((current) => {
        const next = new Set(current);
        next.delete(threadId);
        return next;
      });
    }
  }

  if (archived.status === "loading" && rows.length === 0) return <p className={noteClass} role="status">Loading archived chats…</p>;
  if (archived.status === "error" && rows.length === 0) return <p className={noteClass} role="status">Archived chats couldn’t be loaded.</p>;
  if (rows.length === 0) return <p className={noteClass}>No archived chats</p>;
  return (
    <>
      <ul className={listClass}>
        {rows.slice(0, limit).map((thread) => (
          <li key={thread.id} className="group/row flex min-w-0 items-center rounded-md hover:bg-sidebar-accent" data-active={thread.id === activeThreadId}>
            <a
              href={thread.href}
              className="relative flex min-w-0 flex-1 items-center gap-2 rounded-md py-1.5 pl-3 pr-2 text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
              onClick={(event) => {
                if (event.defaultPrevented || event.button !== 0 || event.shiftKey || event.altKey) return;
                event.preventDefault();
                navigate.toThread(thread.id);
                onNavigate();
              }}
            >
              <span className="absolute inset-y-1.5 left-0 w-0.5 rounded-full opacity-50" style={{ backgroundColor: getColor(thread).accent }} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{thread.displayTitle}</span>
              <span className="shrink-0 text-[10px] tabular-nums">{relativeTime(thread.archivedAt ?? thread.updatedAt, now)}</span>
            </a>
            <button
              type="button"
              aria-label={`Restore ${thread.displayTitle}`}
              disabled={restoring.has(thread.id)}
              onClick={() => void restore(thread.id)}
              className="mr-1 rounded-md px-1.5 py-1 text-[11px] text-muted-foreground outline-none hover:bg-sidebar hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:cursor-wait"
            >
              {restoring.has(thread.id) ? "Restoring…" : "Restore"}
            </button>
          </li>
        ))}
      </ul>
      {(rows.length > limit || paging?.hasNextPage) && (
        <button
          type="button"
          className={smallButtonClass}
          disabled={paging?.isFetchingNextPage}
          onClick={() => {
            setLimit((value) => value + 20);
            if (rows.length <= limit + 20 && paging?.hasNextPage) void paging.fetchNextPage();
          }}
        >
          {paging?.isFetchingNextPage ? "Loading…" : "Show more"}
        </button>
      )}
    </>
  );
}

function SearchResults({ query, grouped, ...tree }: TreeProps & { query: string }) {
  const [limit, setLimit] = useState(20);
  const normalized = query.trim().toLocaleLowerCase();
  const titleMatches = useMemo(() => grouped.visibleThreads.filter((thread) =>
    [thread.displayTitle, grouped.threadContexts.get(thread.id)]
      .some((value) => value?.toLocaleLowerCase().includes(normalized))), [grouped, normalized]);
  const messages = useMessageSearch(query);
  const visibleById = useMemo(() => new Map(grouped.visibleThreads.map((thread) => [thread.id, thread])), [grouped]);
  const titleIds = useMemo(() => new Set(titleMatches.map((thread) => thread.id)), [titleMatches]);
  const messageMatches = messages.matches
    .filter((match) => visibleById.has(match.threadId) && !titleIds.has(match.threadId))
    .slice(0, 20);

  const contextFor = (thread: PluginSidebarThread) => {
    const parent = grouped.parentById.get(thread.id);
    const context = grouped.threadContexts.get(thread.id);
    return parent ? `Helper of ${parent.displayTitle}` : context;
  };
  const row = { activeThreadId: tree.activeThreadId, getColor: tree.getColor, onNavigate: tree.onNavigate, now: tree.now };
  const isParent = (thread: PluginSidebarThread) => tree.parentThreadIds.has(thread.id);

  return (
    <>
      <SidebarSection title="Chats" trailing={<span className={countClass}>{titleMatches.length}</span>}>
        {titleMatches.length ? (
          <>
            <ul className={listClass}>
              {titleMatches.slice(0, limit).map((thread) => (
                <ThreadRow key={thread.id} thread={thread} context={contextFor(thread)} isParent={isParent(thread)} {...row} />
              ))}
            </ul>
            {titleMatches.length > limit && (
              <button type="button" className={smallButtonClass} onClick={() => setLimit((value) => value + 20)}>
                Show next {Math.min(20, titleMatches.length - limit)}
              </button>
            )}
          </>
        ) : <p className={noteClass}>No chat names match</p>}
      </SidebarSection>
      <SidebarSection title="In messages" trailing={<span className={countClass}>{messages.status === "ready" ? messageMatches.length : ""}</span>}>
        {messages.status === "idle" ? <p className={noteClass}>Type {MESSAGE_SEARCH_MIN_LENGTH}+ letters to search inside chats</p>
          : messages.status === "error" ? <p className={noteClass} role="status">Message search isn’t available right now.</p>
            : messageMatches.length ? (
              <ul className={listClass} aria-busy={messages.status === "searching"}>
                {messageMatches.map((match) => {
                  const thread = visibleById.get(match.threadId)!;
                  return <ThreadRow key={
                    match.threadId} thread={thread} context={contextFor(thread)} snippet={match.snippet} {...row} />;
                })}
              </ul>
            ) : <p className={noteClass} role="status">{messages.status === "searching" ? "Searching…" : "No other chats mention this"}</p>}
      </SidebarSection>
    </>
  );
}

function useParentThreadIds() {
  const { data } = useSharedNullRpcQuery(parentThreadContract, "listParentThreads");
  return useMemo(() => new Set(data ?? []), [data]);
}

function NewParentThreadButton({ compact, disabled, onStart }: {
  compact?: boolean;
  disabled: boolean;
  onStart: () => void;
}) {
  return (
    <button
      type="button"
      aria-label="New parent thread"
      title={compact ? "New parent thread: tracks your other threads, reports in plain words, and hands out work" : undefined}
      disabled={disabled}
      onClick={onStart}
      className={compact
        ? "flex size-8 shrink-0 items-center justify-center rounded-md border border-sidebar-border text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:cursor-wait disabled:opacity-60 pointer-coarse:size-11"
        : "flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:cursor-wait disabled:opacity-60"}
    >
      <Icon name="ListTodo" className="size-4" aria-hidden />
      {!compact && <span>New</span>}
    </button>
  );
}

function RunningThreadList({ activeThreadId, activeProjectId, onNavigate }: PluginThreadListProps) {
  useEffect(() => {
    const prev = activeScopeStore.get();
    if (prev.projectId !== activeProjectId || prev.threadId !== activeThreadId) {
      activeScopeStore.set({ projectId: activeProjectId, threadId: activeThreadId });
    }
  }, [activeProjectId, activeThreadId]);
  const navigate = useBbNavigate();
  const sidebar = useSidebarThreads();
  const { threads: sidebarThreads, projects, status } = sidebar;
  const threads = useQuestionStatus(useRoleContinuations(sidebarThreads));
  const parentThreadIds = useParentThreadIds();
  const trial = useHotzTrial();
  const simple = useSimpleMode();
  const teamNames = useTeamNames();
  const roles = useRoles();
  const lineage = useLineage();
  const coordinator = useCoordinator();
  const earlierChiefIds = useMemo(() => coordinator.earlier.map((entry) => entry.threadId), [coordinator.earlier]);
  const parentsInOrder = useMemo(
    () => threads
      .filter((thread) => !thread.isHidden && !thread.isArchived && parentThreadIds.has(thread.id))
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)),
    [threads, parentThreadIds],
  );
  const roster = useMemo(() => deriveRoster({
    threads,
    parentsInOrder,
    chiefThreadId: simple.chiefThreadId,
    teamNames: teamNames.names,
    roles: roles.names,
    lineage: lineage.lineage,
    earlierChiefIds,
  }), [threads, parentsInOrder, simple.chiefThreadId, teamNames.names, roles.names, lineage.lineage, earlierChiefIds]);
  // Wait for everything that places a thread, so nothing flashes into Other (H5).
  const rosterStatus = teamNames.failed || lineage.failed ? "error"
    : simple.loaded && teamNames.loaded && roles.loaded && lineage.loaded && status !== "loading" ? "ready" : "loading";
  const personalProjectId = projects.find((project) => project.isPersonal)?.id ?? projects[0]?.id ?? null;
  function startParentThread() {
    if (personalProjectId === null) return;
    navigate.toPluginPanel(PARENT_CHAT_PATH, { subPath: personalProjectId });
    onNavigate();
  }
  return (
    <div className="pb-3 text-sidebar-foreground" data-classic-sidebar="">
      <SidebarGlass />
      <TeamNameEditor threads={threads} onSave={teamNames.setName} />
      <SimpleSidebarTools
        roster={roster}
        projectId={roster.chief?.projectId ?? personalProjectId}
        activeThreadId={activeThreadId}
        onNavigate={onNavigate}
      >
        {(heading) => (
          <SimpleRoster
            heading={heading}
            roster={roster}
            threads={threads}
            activeThreadId={activeThreadId}
            onNavigate={onNavigate}
            onStartChief={startParentThread}
            status={rosterStatus}
          />
        )}
      </SimpleSidebarTools>
    </div>
  );
}

// Kept independently renderable for the activity and browse regression suite.
export function ActivityList({ activeThreadId, onNavigate }: PluginThreadListProps) {
  const sidebar = useSidebarThreads();
  const threads = useQuestionStatus(useRoleContinuations(sidebar.threads));
  const parentThreadIds = useParentThreadIds();
  const navigate = useBbNavigate();
  const teamNames = useTeamNames();
  const ui = useUiState();
  const [search, setSearch] = useState("");
  const personalProjectId = sidebar.projects.find((project) => project.isPersonal)?.id ?? sidebar.projects[0]?.id ?? null;
  function startParentThread() {
    if (personalProjectId === null) return;
    setSearch("");
    ui.setMode("activity");
    navigate.toPluginPanel(PARENT_CHAT_PATH, { subPath: personalProjectId });
    onNavigate();
  }
  return <>
    <TeamNameEditor threads={threads} onSave={teamNames.setName} />
    <FullSidebar {...{ sidebar, threads, parentThreadIds, activeThreadId, onNavigate, ui, search, setSearch, personalProjectId, startParentThread }} />
  </>;
}

function FullSidebar({ sidebar: { projects, sections, status }, threads, parentThreadIds, activeThreadId,
  onNavigate, ui, search, setSearch, personalProjectId, startParentThread }: {
  sidebar: ReturnType<typeof useSidebarThreads>;
  threads: readonly PluginSidebarThread[];
  parentThreadIds: ReturnType<typeof useParentThreadIds>;
  ui: ReturnType<typeof useUiState>;
  search: string;
  setSearch: (query: string) => void;
  personalProjectId: string | null;
  startParentThread: () => void;
} & Pick<PluginThreadListProps, "activeThreadId" | "onNavigate">) {
  const visible = usePageVisible();
  const [clockRevision, setClockRevision] = useState(0);
  const visits = useRecentVisits(activeThreadId);
  const now = useMemo(() => Date.now(), [threads, visits, clockRevision, visible]);
  const grouped = useMemo(
    () => groupThreads({ threads, projects, sections }, now, visits, parentThreadIds),
    [threads, projects, sections, visits, now, parentThreadIds],
  );
  const colors = useProjectColors(grouped.colorKeysOldestFirst);
  const getColor = (thread: PluginSidebarThread) =>
    colors.getColor(grouped.colorKeyByThread.get(thread.id) ?? thread.projectId);
  const mode = ui.state.mode;
  const openFolders = useMemo(() => new Set(ui.state.openFolders), [ui.state.openFolders]);
  const toggledBuckets = useMemo(() => new Set(ui.state.toggledBuckets), [ui.state.toggledBuckets]);
  const openHelpers = useMemo(() => new Set(ui.state.openHelpers), [ui.state.openHelpers]);
  const closedHelpers = useMemo(() => new Set(ui.state.closedHelpers), [ui.state.closedHelpers]);
  const searchRef = useRef<HTMLInputElement>(null);
  const query = search.trim();

  // Relative times and the Recent window move with the clock, not only with data.
  useEffect(() => {
    if (!visible) return;
    const timer = window.setInterval(() => setClockRevision(value => value + 1), 60_000);
    return () => window.clearInterval(timer);
  }, [visible]);

  // "/" jumps to search from anywhere that isn't already a text field.
  useSlashShortcut(searchRef, false, false, true);

  const contextForActivity = (thread: PluginSidebarThread) => {
    const context = grouped.threadContexts.get(thread.id);
    const project = projects.find((candidate) => candidate.id === thread.projectId);
    return project?.isPersonal && context === project.name ? undefined : context;
  };
  const contextForSection = (thread: PluginSidebarThread) => {
    const project = projects.find((candidate) => candidate.id === thread.projectId);
    return project?.isPersonal ? undefined : project?.name;
  };
  const contextForProject = (thread: PluginSidebarThread) => {
    const context = grouped.threadContexts.get(thread.id);
    const projectName = grouped.projectNames.get(thread.projectId);
    return context && context !== projectName ? context.replace(` · ${projectName}`, "") : undefined;
  };
  const badgeForUpdate = (thread: PluginSidebarThread) =>
    grouped.reviewBadges.get(thread.id) ??
    statusBadge(thread) ??
    (thread.status === "idle" ? "Result" : "Update");
  // A parent row says what its helpers need on its own line, even with them
  // folded away, so the title keeps its width.
  const badgeForParent = (thread: PluginSidebarThread) => statusBadge(thread) ?? (thread.isUnread ? "Unread" : undefined);
  const contextForParent = (thread: PluginSidebarThread) =>
    rollupLabel(grouped.helperGroups.get(thread.id)) ?? contextForActivity(thread);
  const badgeForRunning = (thread: PluginSidebarThread) => {
    const helpers = grouped.helperGroups.get(thread.id);
    if (thread.isUnread) return "Unread";
    if (!isRunning(thread) && helpers?.running) return `${helpers.running} helper${helpers.running === 1 ? "" : "s"} running`;
    return undefined;
  };
  const tree: TreeProps = {
    grouped,
    openHelpers,
    closedHelpers,
    onSetHelpers: ui.setHelpers,
    parentThreadIds,
    activeThreadId,
    getColor,
    onNavigate,
    now,
  };
  const rowContext: RowContext = { activeThreadId, getColor, onNavigate, now };
  const emptyRunningMessage = { loading: "Loading chats…", error: "Chats couldn’t be loaded.", ready: "No running chats" }[status];
  const directoryProps = {
    toggledBuckets,
    onToggleBucket: (key: string) => ui.toggle("toggledBuckets", key),
    getProjectColor: colors.getColor,
  };

  return (
    <ColorKeysContext.Provider value={grouped.colorKeysOldestFirst}>
      <div className="sticky top-0 z-10 border-b border-sidebar-border bg-sidebar px-3 pt-2 pb-2">
        <div className="flex items-center gap-1">
        <div className="grid flex-1 grid-cols-2 gap-1 rounded-lg border border-sidebar-border bg-sidebar-accent/40 p-0.5" aria-label="Sidebar view">
          {(["activity", "browse"] as const).map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={mode === item && !query}
              className="rounded-md px-2 py-1 text-xs font-medium capitalize outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring aria-pressed:bg-sidebar aria-pressed:text-sidebar-foreground aria-pressed:shadow-sm"
              onClick={() => { ui.setMode(item); setSearch(""); }}
            >
              {item}
            </button>
          ))}
        </div>
        <NewParentThreadButton compact disabled={personalProjectId === null} onStart={startParentThread} />
        </div>
        <label className="mt-2 flex items-center gap-2 rounded-md border border-sidebar-border px-2 py-1.5 focus-within:ring-2 focus-within:ring-sidebar-ring">
          <Icon name="Search" className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="sr-only">Search chats and messages</span>
          <input
            ref={searchRef}
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setSearch("");
                searchRef.current?.blur();
              }
            }}
            placeholder="Search chats & messages"
            className="w-full min-w-0 bg-transparent text-xs text-sidebar-foreground outline-none placeholder:text-muted-foreground"
          />
          {!search && <kbd aria-hidden className="shrink-0 rounded border border-sidebar-border px-1 text-[10px] text-muted-foreground">/</kbd>}
        </label>
      </div>
      {query ? (
        <SearchResults query={query} {...tree} />
      ) : mode === "activity" ? (
        <div>
          <SidebarSection
            title="Parent threads"
            headerClass="pl-2"
            trailing={<NewParentThreadButton disabled={personalProjectId === null} onStart={startParentThread} />}
          >
            {grouped.parents.length > 0 ? (
              <ThreadTrees threads={grouped.parents} contextForThread={contextForParent} badgeForThread={badgeForParent} {...tree} />
            ) : (
              <p className={noteClass}>A parent thread keeps track of your other threads, tells you how they’re going in plain words, and hands out work.</p>
            )}
          </SidebarSection>
          <ActivitySection title="Running" threads={grouped.running} emptyMessage={emptyRunningMessage} contextForThread={contextForActivity} badgeForThread={badgeForRunning} {...tree} />
          <ActivitySection title="Needs review" threads={grouped.unseenUpdates} contextForThread={contextForActivity} badgeForThread={badgeForUpdate} {...tree} />
          <ActivitySection title="Pinned" threads={grouped.pinned} contextForThread={contextForActivity} {...tree} />
          <ActivitySection title="Recent" threads={grouped.recent} contextForThread={contextForActivity} {...tree} />
        </div>
      ) : (
        <section aria-label="Browse">
          {([
            ["Folders", grouped.sectionFolders, contextForSection],
            ["Projects", grouped.projectFolders, contextForProject],
          ] as const).map(([title, folders, contextForThread]) => folders.length > 0 && (
            <SidebarSection key={title} title={title}>
              <ul className={listClass}>
                {folders.map((folder) => (
                  <Directory
                    key={folder.key}
                    folder={folder}
                    open={openFolders.has(folder.key)}
                    onToggle={() => ui.toggle("openFolders", folder.key)}
                    contextForThread={contextForThread}
                    {...directoryProps}
                    {...tree}
                  />
                ))}
              </ul>
            </SidebarSection>
          ))}
          <StaleSection threads={grouped.stale} {...tree} />
          <CollapsibleSection title="Archived">
            <ArchivedList {...rowContext} />
          </CollapsibleSection>
        </section>
      )}
    </ColorKeysContext.Provider>
  );
}

export default definePluginApp((app) => {
  app.slots.fileOpener({ id: "website", title: "Website", extensions: ["html", "htm"], component: SitePreview });
  for (const register of [
    registerRolePageNav, registerChatView, registerAskChief,
    registerModelRoute, registerChiefActivity, registerChatMenu,
    registerBotHeader, registerResultPanel, registerChiefLaunch,
    registerBotMentionIcons, registerRunningAgentsWidget,
  ]) register(app);
  // Advertise compatibility only while this Team generation is mounted.
  app.slots.experimental_appOverlay({
    id: "glass-host",
    component: () => createPortal(<meta name="hotz-glass-host" content="1" />, document.head),
  });
  app.slots.experimental_appOverlay({ id: "built-in-focus", component: BuiltInFocus });
  app.slots.experimental_appOverlay({ id: "built-in-glass", component: BuiltInGlass });
  app.slots.experimental_appOverlay({
    id: "bot-mention-icons",
    component: BotMentionIconSync,
  });
  app.slots.experimental_appOverlay({
    id: "text-scale",
    component: TextScaleBridge,
  });
  app.slots.experimental_messageMetadata({ id: "bot-handoffs", placement: "above", component: MessageHandoffs });
  app.slots.messageDirective({ id: RESULT_CARD_DIRECTIVE, component: AgentResultCard });
  for (const panel of [
    { id: "agent-peek", title: "Bot", icon: "UserRound", path: PEEK_PATH, component: withTrialRecovery(AgentPeekPage), experimental_headerTitle: AgentPeekTitle },
    { id: ROLE_CHAT_PATH, title: "New bot chat", icon: "MessageSquare", path: ROLE_CHAT_PATH, component: RoleChatPage },
    { id: PARENT_CHAT_PATH, title: "Chief", icon: "ListTodo", path: PARENT_CHAT_PATH, component: ParentChatPage },
  ] as const) {
    app.slots.navPanel({ ...panel, experimental_hideFromNavigation: true });
  }
  // Gives a thread to one of the Simple mode agents. Menus can't take typed
  // text, so "Custom name…" opens a small name box in the sidebar.
  app.slots.experimental_threadAction({
    id: "add-to-team",
    title: "Add to team as…",
    icon: "UserRound",
    group: "2_organize",
    useData() {
      const { names, setName } = useTeamNames();
      const { displayName } = useBotProfiles();
      const offMutation = useRpcMutation({ contract: teamContract, method: "setNotOnTeam" });
      const { roles, lineage, placements } = useTeamMenu();
      const optedOut = useMemo(() => new Set(lineage.optedOut), [lineage]);
      return {
        names, roles: roles.names, placements, optedOut, edges: lineage.edges, displayName,
        set: setName,
        setOff: (threadId: string, off: boolean) => offMutation.mutate({ threadId, off }),
      };
    },
    item({ thread, data }) {
      if (!data) return null;
      const current = agentNameFor(data.names[thread.id], data.roles);
      const placement = data.placements.get(thread.id);
      const inherited = !current && placement?.kind === "agent" ? placement.agent : null;
      const off = data.optedOut.has(thread.id);
      const hasLineage = thread.parentThreadId !== null || data.edges[thread.id] !== undefined;
      return {
        label: "Add to team as…",
        detail: current ? data.displayName(current) : (inherited ? `${data.displayName(inherited)} · from parent` : off ? "Not on team" : undefined),
        icon: "UserRound",
        choices: {
          heading: inherited ? `In ${data.displayName(inherited)} through its parent. Give it to` : "Give this thread to",
          items: [
            ...data.roles.map((name) => ({ id: `preset:${name}`, label: data.displayName(name), selected: current === name })),
            ...(current && !data.roles.includes(current) ? [{ id: "keep", label: current, selected: true }] : []),
            { id: "custom", label: "Custom name…" },
            // Undo an own role or "Not on team": follow the parent again (A7).
            ...((current || off) && hasLineage ? [{ id: "follow", label: "Follow parent" }] : []),
            ...(current && !hasLineage ? [{ id: "remove", label: "Remove from team" }] : []),
            ...(!off && (current || inherited) ? [{ id: "off", label: "Not on team" }] : []),
          ],
        },
        run: async ({ value }) => {
          if (value === "custom") requestTeamNameEdit(thread.id);
          else if (value === "remove") await data.set(thread.id, null);
          else if (value === "follow") await data.setOff(thread.id, false);
          else if (value === "off") await data.setOff(thread.id, true);
          else if (value?.startsWith("preset:")) await data.set(thread.id, value.slice("preset:".length));
        },
      };
    },
  });
  app.composer.customize(classicQueue);
  // The status board and inline cards sit above the chat composer.
  for (const [id, component] of [
    ["parent-board", withTrialRecovery(ParentBoardBanner)],
    ["simple-ask-cards", AskCardsBanner],
    ["learning-card", LearningCardBanner],
    ["chat-bubbles", ChatBubblesBridge],
    ["bot-mentions", BotMentionsBanner],
    // Existing threads mount their picker inside ChatControls to share the bot's command handler.
    ["skill-picker", () => <SkillPicker />],
    ["composer-stop", ComposerStop],
    ["composer-action", ComposerAction],
    ["chat-controls", ChatControls],
  ] as const) {
    app.composer.customize({
      id,
      scopes: id === "bot-mentions" || id === "composer-action" ? ["thread", "new-thread"] : id === "skill-picker" ? ["new-thread"] : ["thread"],
      banners: [{ id, chrome: "bare", component }],
    });
  }
  // Lets a thread the user started by hand become a parent thread, or stop being one.
  app.slots.experimental_threadAction({
    id: "parent-thread",
    title: "Parent thread",
    icon: "ListTodo",
    group: "2_organize",
    useData() {
      const ids = useParentThreadIds();
      const mutation = useRpcMutation({ contract: parentThreadContract, method: "setParentThread" });
      return { ids, set: (threadId: string, isParent: boolean) => mutation.mutate({ threadId, isParent }) };
    },
    item({ thread, data }) {
      if (!data) return null;
      const isParent = data.ids.has(thread.id);
      return {
        label: isParent ? "Stop being a parent thread" : "Make parent thread",
        icon: "ListTodo",
        run: async () => { await data.set(thread.id, !isParent); },
      };
    },
  });
  app.slots.experimental_threadList({
    id: "running-first-plus",
    title: "CrystalBot",
    description: "Sidebar with Chief, bots, chats and message search.",
    component: withTrialRecovery(RunningThreadList),
  });
});
