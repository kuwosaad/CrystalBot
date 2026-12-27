import { defineRpcContract } from "@get-bb/plugin-sdk";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import { resolvePlacements, type Lineage, type Placement } from "../team/team-lineage";
import { agentNameFor, type RoleRecord } from "../team/team";
import { isRunning, STALE_AFTER_MS } from "../chat/thread-groups";
import { createExternalStore } from "../interface/ui-shared";

const threadIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const projectIdSchema = z.string().min(1).max(128);

export const runProgressSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("determinate"),
    completed: z.number().int().min(0),
    total: z.number().int().min(1),
  }).strict(),
  z.object({
    kind: z.literal("indeterminate"),
  }).strict(),
]);
export type RunProgress = z.infer<typeof runProgressSchema>;

export const runningProgressItemSchema = z.object({
  threadId: threadIdSchema,
  /** Epoch ms when the current run began; null when unavailable (never thread creation age). */
  runStartedAt: z.number().finite().nullable(),
  progress: runProgressSchema,
  reviewOf: threadIdSchema.optional(),
  writerState: z.literal("findings").optional(),
}).strict();
export type RunningProgressItem = z.infer<typeof runningProgressItemSchema>;

export const runningProgressContract = defineRpcContract({
  snapshot: {
    input: z.object({ projectId: projectIdSchema }).strict(),
    output: z.object({
      items: z.array(runningProgressItemSchema),
      idleParentIds: z.array(threadIdSchema).optional(),
      observedAt: z.number().finite(),
    }).strict(),
    tags: () => ["running-progress", "reviews", "team-roles", "team-names", "team-lineage"],
  },
});

/** Tracks the currently active project/thread scope observed from the sidebar without writing any settings. */
export interface ActiveScope {
  projectId: string | null;
  threadId: string | null;
}

export const activeScopeStore = createExternalStore<ActiveScope>({ projectId: null, threadId: null });

export function formatElapsed(runStartedAt: number | null, now: number): string {
  if (runStartedAt === null || !Number.isFinite(runStartedAt) || !Number.isFinite(now)) return "—";
  const totalSeconds = Math.max(0, Math.floor((now - runStartedAt) / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) return `${totalMinutes}m ${String(seconds).padStart(2, "0")}s`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${String(minutes).padStart(2, "0")}m`;
}

export function progressPercent(progress: RunProgress): number | null {
  if (progress.kind !== "determinate" || progress.total <= 0) return null;
  const clamped = Math.max(0, Math.min(progress.total, progress.completed));
  return Math.round((clamped / progress.total) * 100);
}

export function progressLabel(progress: RunProgress): string | null {
  if (progress.kind !== "determinate" || progress.total <= 0) return null;
  const clamped = Math.max(0, Math.min(progress.total, progress.completed));
  return `${clamped}/${progress.total}`;
}

export interface RunningAgentRow {
  threadId: string;
  href: string;
  /** Routing/identity key ("Chief" or role name). */
  agentKey: string;
  /** Shown name of the bot or Chief. */
  label: string;
  /** Full authorized title for the widget, including a suffix for duplicate jobs. */
  jobTitle: string | null;
  /** Minimal distinguishing label when a bot has multiple concurrent runs or for Chief helpers. */
  detail: string | null;
  isChief: boolean;
  role: RoleRecord | null;
  runStartedAt: number | null;
  progress: RunProgress;
  updatedAt: number;
}

export type IdleParent = Pick<RunningAgentRow, "threadId" | "agentKey" | "label" | "jobTitle" | "role" | "isChief">;

export interface SelectRunningAgentsInput {
  idleParentIds?: readonly string[];
  threads: readonly PluginSidebarThread[];
  roles: readonly RoleRecord[];
  teamNames: Readonly<Record<string, string>>;
  lineage: Lineage;
  chiefThreadId: string | null;
  earlierChiefIds?: ReadonlySet<string>;
  currentProjectId: string | null;
  serverProgress: ReadonlyMap<string, RunningProgressItem>;
  displayName: (name: string) => string;
  now: number;
}

const MAX_DETAIL_LEN = 32;

function trimDetail(title: string | null | undefined): string | null {
  const clean = (title ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return null;
  return clean.length > MAX_DETAIL_LEN ? `${clean.slice(0, MAX_DETAIL_LEN - 1).trimEnd()}…` : clean;
}

/**
 * Pure, privacy-safe selector for currently running authorized team agents in the active project.
 * Excludes idle, archived, hidden, stale, other-project, private-role, opted-out,
 * detached children, and unknown-ownership threads.
 */
export function selectRunningAgents(input: SelectRunningAgentsInput): RunningAgentRow[] {
  return selectRunningWork(input).rows;
}

export function selectRunningWork(input: SelectRunningAgentsInput) {
  const {
    threads,
    roles,
    teamNames,
    lineage,
    chiefThreadId,
    earlierChiefIds = new Set<string>(),
    currentProjectId,
    serverProgress,
    displayName,
    now,
  } = input;

  // Fail closed when active project scope cannot be established.
  const idleParents = new Map<string, IdleParent>();
  if (!currentProjectId) return { rows: [], idleParents };
  const authorizedIdle = new Set(input.idleParentIds);

  const roleByName = new Map(roles.map((role) => [role.name, role]));
  const roleNames = roles.map((role) => role.name);
  const optedOut = new Set(lineage.optedOut);
  const parentOf = new Map(threads.map((thread) => [thread.id, thread.parentThreadId]));
  const privateAncestor = (id: string) => {
    const seen = new Set<string>();
    for (let current: string | null = id; current && current !== chiefThreadId; current = parentOf.get(current) ?? lineage.edges[current] ?? null) {
      if (seen.has(current) || seen.size >= 64 || optedOut.has(current)) return true;
      seen.add(current);
      if (placements.get(current)?.kind === "chief") break;
      const assigned = teamNames[current]?.trim().toLocaleLowerCase();
      if (!assigned) continue;
      const role = roles.find((record) => record.name.toLocaleLowerCase() === assigned);
      if (!role || ((role as { effectiveTitanPrivate?: boolean }).effectiveTitanPrivate ?? role.titanPrivate)) return true;
    }
    return false;
  };
  const placements = resolvePlacements({
    threads,
    teamNames,
    roleFor: (stored) => agentNameFor(stored, roleNames),
    chiefThreadId,
    edges: lineage.edges,
    optedOut,
    earlierChiefIds,
  });

  const candidates: Array<{
    thread: PluginSidebarThread;
    placement: Exclude<Placement, { kind: "other" }>;
    agentKey: string;
    label: string;
    isChief: boolean;
    role: RoleRecord | null;
    runStartedAt: number | null;
    progress: RunProgress;
  }> = [];

  for (const thread of threads) {
    if (thread.isArchived || thread.isHidden) continue;
    if (thread.projectId !== currentProjectId) continue;
    const running = isRunning(thread);
    const serverItem = serverProgress.get(thread.id);
    if (running ? !serverItem || now - thread.updatedAt >= STALE_AFTER_MS : !authorizedIdle.has(thread.id)) continue;
    if (thread.parentThreadId !== null && thread.parentNotifications === "off" && !serverItem?.reviewOf) continue;
    if (serverItem?.reviewOf && (serverItem.reviewOf !== thread.parentThreadId || teamNames[thread.id]?.toLowerCase() !== "reviewer")) continue;
    if (optedOut.has(thread.id) || privateAncestor(thread.id)) continue;

    const placement = placements.get(thread.id);
    if (!placement || placement.kind === "other") continue;
    const role = placement.kind === "agent" ? roleByName.get(placement.agent) : null;
    if (role === undefined || role?.titanPrivate) continue;
    const agentKey = role?.name ?? "Chief";
    const identity = { role, agentKey, label: displayName(agentKey), isChief: role === null };
    if (!running) {
      idleParents.set(thread.id, { ...identity, threadId: thread.id, jobTitle: thread.displayTitle?.trim() || null });
    } else if (serverItem) {
      candidates.push({ ...identity, thread, placement, runStartedAt: serverItem.runStartedAt, progress: serverItem.progress });
    }
  }

  // Deterministic order: earliest active run first, then newest updatedAt, then threadId.
  candidates.sort((a, b) => {
    if (a.runStartedAt !== null && b.runStartedAt !== null && a.runStartedAt !== b.runStartedAt) {
      return a.runStartedAt - b.runStartedAt;
    }
    if (a.runStartedAt !== null && b.runStartedAt === null) return -1;
    if (a.runStartedAt === null && b.runStartedAt !== null) return 1;
    return b.thread.updatedAt - a.thread.updatedAt || a.thread.id.localeCompare(b.thread.id);
  });

  // Count concurrent runs per bot to decide when a minimal distinguishing label is needed.
  const countsByAgent = new Map<string, number>();
  for (const item of candidates) {
    countsByAgent.set(item.agentKey, (countsByAgent.get(item.agentKey) ?? 0) + 1);
  }

  // Track duplicate detail labels within the same bot so identical titles still stay distinct.
  const detailTotals = new Map<string, number>();
  const baseDetails = candidates.map((item) => {
    const needsDetail = (countsByAgent.get(item.agentKey) ?? 0) > 1 || item.placement.kind === "chief-helper";
    if (!needsDetail) return null;
    const base = trimDetail(item.thread.displayTitle) ?? (item.placement.kind === "chief-helper" ? "Helper" : "Task");
    const key =
      `${item.agentKey}\0${base.toLowerCase()}`;
    detailTotals.set(key, (detailTotals.get(key) ?? 0) + 1);
    return base;
  });

  const detailSeen = new Map<string, number>();
  const rows = candidates.map((item, index) => {
    const base = baseDetails[index];
    let detail = base;
    let jobTitle = item.thread.displayTitle?.trim() || null;
    if (serverProgress.get(item.thread.id)?.writerState === "findings") jobTitle = ["Fixing review findings", jobTitle].filter(Boolean).join(" · ");
    if (base !== null) {
      const key =
        `${item.agentKey}\0${base.toLowerCase()}`;
      if ((detailTotals.get(key) ?? 0) > 1) {
        const nextIndex = (detailSeen.get(key) ?? 0) + 1;
        detailSeen.set(key, nextIndex);
        detail = `${base} #${nextIndex}`;
        jobTitle = jobTitle ? `${jobTitle} #${nextIndex}` : detail;
      }
    }
    return {
      threadId: item.thread.id,
      href: item.thread.href,
      agentKey: item.agentKey,
      label: item.label,
      detail,
      jobTitle,
      isChief: item.isChief,
      role: item.role,
      runStartedAt: item.runStartedAt,
      progress: item.progress,
      updatedAt: item.thread.updatedAt,
    };
  });
  for (const row of rows) {
    const writer = serverProgress.get(row.threadId)?.reviewOf;
    const parent = writer && idleParents.get(writer);
    if (parent) parent.jobTitle = ["Waiting for review", parent.jobTitle].filter(Boolean).join(" · ");
  }
  return { rows, idleParents };
}

/**
 * Resolve current project scope from URL, sidebar state, or Chief thread.
 * Fails closed (returns null) when the URL project and sidebar scope disagree
 * during a project transition so rows from another project are never leaked.
 */
export function resolveCurrentProjectId(
  scope: ActiveScope,
  threads: readonly PluginSidebarThread[],
  chiefThreadId: string | null,
  pathname: string,
): string | null {
  const match = pathname.match(/^\/projects\/([^/]+)/);
  let urlProjectId: string | null = null;
  if (match?.[1]) {
    try {
      urlProjectId = decodeURIComponent(match[1]);
    } catch {
      urlProjectId = match[1];
    }
  }

  const activeThreadProjectId = scope.threadId
    ? (threads.find((thread) => thread.id === scope.threadId)?.projectId ?? null)
    : null;

  if (urlProjectId) {
    if (scope.projectId && scope.projectId !== urlProjectId) return null;
    if (activeThreadProjectId && activeThreadProjectId !== urlProjectId) return null;
    return urlProjectId;
  }

  if (scope.projectId) {
    if (activeThreadProjectId && activeThreadProjectId !== scope.projectId) return null;
    return scope.projectId;
  }
  if (activeThreadProjectId) return activeThreadProjectId;
  if (chiefThreadId) {
    const chief = threads.find((thread) => thread.id === chiefThreadId);
    if (chief?.projectId) return chief.projectId;
  }
  return null;
}
