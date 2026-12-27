import type {
  PluginSidebarSection,
  PluginSidebarThreadsState,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { waitingForInput } from "../decisions/live-asks";
import { unseenUpdateAt } from "../activity/unread-results";
import { sectionColorKey } from "../appearance/project-colors";

const DAY_MS = 24 * 60 * 60 * 1000;
export const RECENT_WINDOW_MS = 7 * DAY_MS;
/** A failure stays in Needs review this long after it happened, even once read. */
export const FAILURE_WINDOW_MS = 7 * DAY_MS;
/** A chat tree with no activity for this long is offered for cleanup. */
export const STALE_AFTER_MS = 14 * DAY_MS;

export interface BrowseFolder {
  key: string;
  id: string;
  name: string;
  kind: "section" | "project";
  /** Top-level chats only; helpers are reached through their parent's row. */
  threads: PluginSidebarThread[];
}

export interface HelperGroup {
  /** Every helper below this chat, deepest included, hot ones first. */
  all: PluginSidebarThread[];
  /** Helpers that are running or waiting on you. */
  hot: PluginSidebarThread[];
  running: number;
  needsInput: number;
  /** Helpers with a live question or approval. */
  needsYou: number;
}

export { waitingForInput as helperNeedsYou };

/** "2 need you · 3 running" for a parent row; undefined when nothing is going on. */
export function rollupLabel(group: HelperGroup | undefined): string | undefined {
  if (!group) return undefined;
  const parts = [
    group.needsYou > 0 ? `${group.needsYou} need${group.needsYou === 1 ? "s" : ""} you` : null,
    group.running > 0 ? `${group.running} running` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : undefined;
}

export type DateBucket = "today" | "yesterday" | "week" | "month" | "older";
export const dateBuckets: readonly { key: DateBucket; label: string; openByDefault: boolean }[] = [
  { key: "today", label: "Today", openByDefault: true },
  { key: "yesterday", label: "Yesterday", openByDefault: true },
  { key: "week", label: "This week", openByDefault: true },
  { key: "month", label: "This month", openByDefault: false },
  { key: "older", label: "Older", openByDefault: false },
];

export function dateBucketFor(at: number, now: number): DateBucket {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const today = midnight.getTime();
  if (at >= today) return "today";
  if (at >= today - DAY_MS) return "yesterday";
  if (now - at < 7 * DAY_MS) return "week";
  if (now - at < 30 * DAY_MS) return "month";
  return "older";
}

export function relativeTime(at: number, now: number): string {
  const diff = Math.max(0, now - at);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  if (days < 30) return `${Math.floor(days / 7)}w`;
  if (days < 365) return `${Math.floor(days / 30)}mo`;
  return `${Math.floor(days / 365)}y`;
}

export function isRunning(thread: PluginSidebarThread): boolean {
  if (waitingForInput(thread) || thread.runtimeStatus === "waiting-for-host") return false;
  return (
    thread.runtimeStatus === "active" ||
    thread.runtimeStatus === "starting" ||
    thread.runtimeStatus === "stopping" ||
    thread.runtimeStatus === "provisioning" ||
    Object.values(thread.activity).some((count) => count > 0)
  );
}

/** Unlinks the members of a parent loop. Children outside the loop keep their parent. */
export function dropCyclicParents(parents: Map<string, string>) {
  const checked = new Set<string>();
  for (const start of parents.keys()) {
    const path = new Set<string>();
    let id: string | undefined = start;
    while (id && !checked.has(id) && !path.has(id)) {
      path.add(id);
      id = parents.get(id);
    }
    if (id && path.has(id)) {
      // Walk the closed loop once. Any children outside it keep their own parent.
      while (id && parents.has(id)) {
        const parent = parents.get(id);
        parents.delete(id);
        id = parent;
      }
    }
    for (const visited of path) checked.add(visited);
  }
}

/** Every chat with a visible helper working at any depth below it. "Not on team" cuts a branch loose, as in placement. */
export function workingParents(
  threads: readonly PluginSidebarThread[],
  edges: Readonly<Record<string, string>> = {},
  continuations: Readonly<Record<string, string>> = {},
  optedOut: readonly string[] = [],
): Set<string> {
  // Remembered links cover a helper whose parent was archived, as the sidebar's placement does.
  const parents = new Map(Object.entries(edges));
  for (const { id, parentThreadId } of threads) if (parentThreadId) parents.set(id, parentThreadId);
  for (const [id, parent] of parents) parents.set(id, continuations[parent] ?? parent);
  for (const id of optedOut) parents.delete(id);
  dropCyclicParents(parents);
  const found = new Set<string>();
  for (const thread of threads) {
    if (thread.isHidden || thread.isArchived || !isRunning(thread)) continue;
    let parent = parents.get(thread.id);
    while (parent && !found.has(parent)) {
      found.add(parent);
      parent = parents.get(parent);
    }
  }
  return found;
}

export function isFailed(thread: PluginSidebarThread): boolean {
  return thread.status === "error" && !isRunning(thread);
}

/** A short status word for any row; undefined means the row needs no badge. */
export function statusBadge(thread: PluginSidebarThread): string | undefined {
  if (waitingForInput(thread)) return "Needs input";
  if (thread.runtimeStatus === "waiting-for-host") return "Machine offline";
  if (isFailed(thread) || thread.indicator === "unread-error") return "Failed";
  return undefined;
}

function newestFirst(a: PluginSidebarThread, b: PluginSidebarThread): number {
  return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
}

function pinnedOrder(a: PluginSidebarThread, b: PluginSidebarThread): number {
  const first = a.pinSortKey;
  const second = b.pinSortKey;
  if (first !== second) {
    if (first === null) return 1;
    if (second === null) return -1;
    return first < second ? -1 : 1;
  }
  return (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0) || newestFirst(a, b);
}

function sectionForThread(
  thread: PluginSidebarThread,
  threadsById: ReadonlyMap<string, PluginSidebarThread>,
  sectionsById: ReadonlyMap<string, PluginSidebarSection>,
): PluginSidebarSection | undefined {
  const visited = new Set<string>();
  let current: PluginSidebarThread | undefined = thread;
  while (current && !visited.has(current.id)) {
    if (current.sectionId !== null) {
      const section = sectionsById.get(current.sectionId);
      if (section) return section;
    }
    if (current.parentThreadId === null) return undefined;
    visited.add(current.id);
    current = threadsById.get(current.parentThreadId);
  }
  return undefined;
}

/**
 * The visible top-level chat a helper belongs under, or null when the thread
 * is itself top-level. A pinned helper stays top-level because the user asked
 * to see it directly; a helper whose parents are all hidden, archived, or
 * missing also stays top-level so it never disappears.
 */
function rootFor(
  thread: PluginSidebarThread,
  visibleById: ReadonlyMap<string, PluginSidebarThread>,
  parentThreadIds: ReadonlySet<string>,
): PluginSidebarThread | null {
  // Parent threads always get their own row in Parent threads.
  if (thread.isPinned || parentThreadIds.has(thread.id)) return null;
  const visited = new Set<string>([thread.id]);
  let root: PluginSidebarThread | null = null;
  let parentId = thread.parentThreadId;
  while (parentId !== null) {
    // A parent loop is bad data; keeping the chat top-level keeps it findable.
    if (visited.has(parentId)) return null;
    visited.add(parentId);
    const parent = visibleById.get(parentId);
    if (!parent) break;
    root = parent;
    if (parent.isPinned || parentThreadIds.has(parent.id)) break;
    parentId = parent.parentThreadId;
  }
  return root;
}

function needsYou(thread: PluginSidebarThread): boolean {
  return waitingForInput(thread) || thread.runtimeStatus === "waiting-for-host" || unseenUpdateAt(thread) !== null;
}

export function groupThreads({
  threads,
  projects,
  sections,
}: Pick<PluginSidebarThreadsState, "threads" | "projects" | "sections">,
now = Date.now(),
visits: ReadonlyMap<string, number> = new Map(),
parentThreadIds: ReadonlySet<string> = new Set(),
) {
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const personalProjectIds = new Set(projects.filter((project) => project.isPersonal).map((project) => project.id));
  const sectionsById = new Map(sections.map((section) => [section.id, section]));
  const threadsById = new Map(threads.map((thread) => [thread.id, thread]));
  const visibleThreads = threads.filter((thread) => !thread.isHidden && !thread.isArchived);
  const visibleById = new Map(visibleThreads.map((thread) => [thread.id, thread]));

  const sectionIdsByThread = new Map<string, string>();
  const threadContexts = new Map<string, string>();
  const parentById = new Map<string, PluginSidebarThread>();
  const helpersByRoot = new Map<string, PluginSidebarThread[]>();
  const roots: PluginSidebarThread[] = [];

  for (const thread of visibleThreads) {
    const projectName = projectNames.get(thread.projectId) ?? thread.projectId;
    const section = sectionForThread(thread, threadsById, sectionsById);
    threadContexts.set(thread.id, section
      ? personalProjectIds.has(thread.projectId) ? section.name : `${section.name} · ${projectName}`
      : projectName);
    if (section) sectionIdsByThread.set(thread.id, section.id);

    const root = rootFor(thread, visibleById, parentThreadIds);
    // A helper the user filed into a different folder than its parent stays
    // visible in that folder instead of folding away.
    const movedAway = root !== null && thread.sectionId !== null && sectionsById.has(thread.sectionId) &&
      sectionForThread(root, threadsById, sectionsById)?.id !== thread.sectionId;
    if (root && !movedAway) {
      parentById.set(thread.id, root);
      const list = helpersByRoot.get(root.id) ?? [];
      list.push(thread);
      helpersByRoot.set(root.id, list);
    } else {
      roots.push(thread);
    }
  }

  const helperGroups = new Map<string, HelperGroup>();
  for (const [rootId, list] of helpersByRoot) {
    const hot = list.filter((helper) => isRunning(helper) || needsYou(helper)).sort(newestFirst);
    const hotIds = new Set(hot.map((helper) => helper.id));
    const waiting = list.filter(waitingForInput).length;
    helperGroups.set(rootId, {
      all: [...hot, ...list.filter((helper) => !hotIds.has(helper.id)).sort(newestFirst)],
      hot,
      running: list.filter(isRunning).length,
      needsInput: waiting,
      needsYou: waiting,
    });
  }

  /** Last activity and last visit across a chat and all of its helpers. */
  const treeActivityAt = new Map<string, number>();
  const recentAtById = new Map<string, number>();
  for (const root of roots) {
    const tree = [root, ...(helpersByRoot.get(root.id) ?? [])];
    treeActivityAt.set(root.id, Math.max(...tree.map((thread) => thread.updatedAt)));
    const readAt = Math.max(...tree.map((thread) =>
      Math.max(thread.lastReadAt ?? -Infinity, visits.get(thread.id) ?? -Infinity)));
    if (Number.isFinite(readAt)) recentAtById.set(root.id, readAt);
  }

  const parents: PluginSidebarThread[] = [];
  const running: PluginSidebarThread[] = [];
  const review: { thread: PluginSidebarThread; at: number }[] = [];
  const pinned: PluginSidebarThread[] = [];
  const recent: PluginSidebarThread[] = [];
  const stale: PluginSidebarThread[] = [];
  const reviewBadges = new Map<string, string>();
  let nextRecentBoundaryAt: number | null = null;

  for (const root of roots) {
    const helpers = helperGroups.get(root.id);
    const helperList = helpers?.all ?? [];
    const rootWaiting = waitingForInput(root);
    const treeNeedsInput = rootWaiting || (helpers?.needsInput ?? 0) > 0;
    const treeRunning = isRunning(root) || (helpers?.running ?? 0) > 0;
    const rootAttentionAt = unseenUpdateAt(root);
    const helperAttention = helperList.filter((helper) => !isRunning(helper) && needsYou(helper));
    const recentFailure = isFailed(root) && now - root.updatedAt < FAILURE_WINDOW_MS;
    const offline = root.runtimeStatus === "waiting-for-host";

    if (parentThreadIds.has(root.id)) {
      // Parent threads live in their own list; a badge says when they or
      // their helpers want you instead of moving them to Needs review.
      parents.push(root);
      if (!rootWaiting && (helpers?.needsInput ?? 0) > 0) reviewBadges.set(root.id, "Helper needs input");
      else if (rootAttentionAt === null && helperAttention.length > 0) reviewBadges.set(root.id, "Helper result");
      continue;
    }
    if (treeNeedsInput) {
      review.push({ thread: root, at: rootWaiting ? root.latestAttentionAt : Math.max(...helperList.filter(waitingForInput).map((h) => h.latestAttentionAt)) });
      if (!rootWaiting) reviewBadges.set(root.id, "Helper needs input");
      continue;
    }
    if (treeRunning) {
      running.push(root);
      continue;
    }
    if (rootAttentionAt !== null || helperAttention.length > 0 || recentFailure || offline) {
      const at = Math.max(
        rootAttentionAt ?? -Infinity,
        recentFailure || offline ? root.updatedAt : -Infinity,
        ...helperAttention.map((helper) => unseenUpdateAt(helper) ?? helper.updatedAt),
      );
      review.push({ thread: root, at });
      if (rootAttentionAt === null && !recentFailure && !offline) reviewBadges.set(root.id, "Helper result");
      continue;
    }
    if (root.isPinned) {
      pinned.push(root);
      continue;
    }

    const activityAt = treeActivityAt.get(root.id) ?? root.updatedAt;
    if (now - activityAt >= STALE_AFTER_MS) stale.push(root);

    const readAt = recentAtById.get(root.id);
    if (readAt !== undefined && readAt <= now && now - readAt < RECENT_WINDOW_MS) {
      recent.push(root);
      const boundary = readAt + RECENT_WINDOW_MS;
      if (nextRecentBoundaryAt === null || boundary < nextRecentBoundaryAt) nextRecentBoundaryAt = boundary;
    }
  }

  const byFolder = new Map<string, BrowseFolder>();
  function browseFolder(kind: BrowseFolder["kind"], id: string, name: string) {
    const key = `${kind}:${id}`;
    let folder = byFolder.get(key);
    if (!folder) {
      folder = { key, id, name, kind, threads: [] };
      byFolder.set(key, folder);
    }
    return folder;
  }
  for (const section of sections) browseFolder("section", section.id, section.name);
  for (const project of projects) if (project.isPersonal) browseFolder("project", project.id, project.name);
  for (const root of roots) {
    const sectionId = sectionIdsByThread.get(root.id);
    if (sectionId) browseFolder("section", sectionId, sectionsById.get(sectionId)!.name).threads.push(root);
    if (!sectionId || !personalProjectIds.has(root.projectId)) {
      browseFolder("project", root.projectId, projectNames.get(root.projectId) ?? root.projectId).threads.push(root);
    }
  }

  const byActivity = (a: PluginSidebarThread, b: PluginSidebarThread) =>
    (treeActivityAt.get(b.id) ?? b.updatedAt) - (treeActivityAt.get(a.id) ?? a.updatedAt) || a.id.localeCompare(b.id);
  for (const folder of byFolder.values()) folder.threads.sort(byActivity);
  const sortFolders = (a: BrowseFolder, b: BrowseFolder) =>
    a.name.localeCompare(b.name) || a.key.localeCompare(b.key);
  const sectionFolders = sections.map((section) => byFolder.get(`section:${section.id}`)!).sort(sortFolders);
  // Empty projects add noise. Folders stay because the user made them on
  // purpose, and Personal stays because its pencil starts an unfiled chat.
  const projectFolders = [...byFolder.values()]
    .filter((folder) => folder.kind === "project" && (folder.threads.length > 0 || personalProjectIds.has(folder.id)))
    .sort(sortFolders);

  // A chat in a real project wears that project's color, even when it is
  // filed in a folder; Personal chats wear their folder's color.
  const colorKeyByThread = new Map<string, string>();
  for (const thread of visibleThreads) {
    const sectionId = sectionIdsByThread.get(thread.id);
    colorKeyByThread.set(thread.id, sectionId && personalProjectIds.has(thread.projectId) ? sectionColorKey(sectionId) : thread.projectId);
  }
  // Oldest first, so a new project or folder is the one that adapts.
  const firstSeen = new Map<string, number>();
  for (const thread of threads) {
    const seen = firstSeen.get(thread.projectId);
    if (seen === undefined || thread.createdAt < seen) firstSeen.set(thread.projectId, thread.createdAt);
  }
  for (const section of sections) firstSeen.set(sectionColorKey(section.id), section.createdAt);
  const colorKeysOldestFirst = [
    ...projects.filter((project) => project.isPersonal).map((project) => project.id),
    ...[...projects.filter((project) => !project.isPersonal).map((project) => project.id), ...sections.map((section) => sectionColorKey(section.id))]
      .sort((a, b) => (firstSeen.get(a) ?? Infinity) - (firstSeen.get(b) ?? Infinity) || a.localeCompare(b)),
  ];

  return {
    visibleThreads: [...visibleThreads].sort(newestFirst),
    roots,
    parents: parents.sort(byActivity),
    colorKeyByThread,
    colorKeysOldestFirst,
    running: running.sort(byActivity),
    unseenUpdates: review
      .sort((a, b) => b.at - a.at || newestFirst(a.thread, b.thread))
      .map(({ thread }) => thread),
    reviewBadges,
    pinned: pinned.sort(pinnedOrder),
    recent: recent.sort((a, b) =>
      (recentAtById.get(b.id) ?? 0) - (recentAtById.get(a.id) ?? 0) || newestFirst(a, b)),
    stale: stale.sort(byActivity),
    sectionFolders,
    projectFolders,
    folders: [...sectionFolders, ...projectFolders],
    helperGroups,
    parentById,
    treeActivityAt,
    nextRecentBoundaryAt,
    recentAtById,
    projectNames,
    threadContexts,
    sectionIdsByThread,
  };
}

export type GroupedThreads = ReturnType<typeof groupThreads>;
