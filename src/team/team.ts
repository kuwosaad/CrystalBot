import { waitingForInput } from "../decisions/live-asks";
import { EYE_COLOR_PATTERN } from "../appearance/eye-colors";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import { isFailed, isRunning } from "../chat/thread-groups";
import { EMPTY_LINEAGE, resolvePlacements, type Lineage, type Placement } from "./team-lineage";

/**
 * Simple mode: the sidebar shows one chief (a parent thread) and its direct
 * helpers by team name instead of the full thread list. It is only another
 * view of the same threads; nothing about the threads changes.
 */

export const TEAM_PRESETS = ["Builder", "Researcher", "Applications", "Designer"] as const;
export const TEAM_NAME_MAX = 40;
export const MAX_TEAM_ROLES = 50;
/** `::agent-result{thread="thr_…"}` in the Chief's reply draws a live result card. */
export const RESULT_CARD_DIRECTIVE_NAME = "agent-result";
export const ROLE_DESCRIPTION_MAX = 200;
/** Resting eye styles an agent can have; the avatar engine animates around them. */
export const ROLE_EYES = ["neutral", "happy", "focused", "wide", "sleepy", "sideways", "curious", "sparkle", "wink", "loved", "oops"] as const;
export const ROLE_SHAPES = ["round", "squircle", "capsule", "egg", "ghost", "kitty", "antenna"] as const;
export type RoleShape = (typeof ROLE_SHAPES)[number];

export type RoleEyes = (typeof ROLE_EYES)[number];

/** A role on the team. It outlives its threads and keeps their history. */
export interface RoleExecution {
  providerId: string;
  model?: string;
}

export interface RoleRecord {
  /** Stable routing key. UI labels use displayName when set. */
  name: string;
  displayName?: string;
  description: string;
  eyes: RoleEyes | null;
  shape?: RoleShape | null;
  /** Null or absent keeps automatic contrast against the shell. */
  eyeColor?: string | null;
  /** A shell palette name (pearl, obsidian, amber, cyan, indigo, teal, orchid, copper, slate), a legacy name, or #rrggbb. */
  color: string | null;
  execution?: RoleExecution;
  learning?: boolean;
  titanPrivate?: boolean;
  /**
   * The bot's main chat. A BB thread id, possibly an earlier part of a linked
   * model-switch chain; resolve it with `resolveBotHome`. Optional: older
   * records have none until the user picks or starts one.
   */
  home?: string;
  roleId?: string;
  /** The one bot that coordinates the others. Derived on read, never stored in the role row. */
  isCoordinator?: boolean;
  createdAt: number;
}

// Legacy bots keep their original draft IDs until a routing rename. Every newly
// created or renamed bot has a UUID, even if two were created in the same tick.
export function roleIdentity(role: Pick<RoleRecord, "roleId" | "createdAt">) {
  return role.roleId ?? String(role.createdAt);
}

/** Marks a chat started as an explicit task, so it is never mistaken for a bot's main chat. */
export interface RoleTaskRecord {
  role: string;
  /** The chat that assigned it, if any. */
  origin: string | null;
  createdAt: number;
}

/** The team every install starts with; users can rename or delete these later. */
export const DEFAULT_ROLES: readonly Omit<RoleRecord, "createdAt">[] = [
  { name: "Builder", description: "Writes and fixes code.", eyes: null, color: null },
  { name: "Researcher", description: "Finds things out and writes reports.", eyes: null, color: null },
  { name: "Applications", description: "Fills in forms and follows up.", eyes: null, color: null },
  { name: "Designer", description: "Mockups, decks and visual review.", eyes: null, color: null },
];

// Keep the original seed timestamps so older installs need no migration.
export const starterRoles: RoleRecord[] = DEFAULT_ROLES.map((role, index) => ({ ...role, createdAt: index + 1 }));

export function isUntouchedStarter({ effectiveTitanPrivate: _privacy, ...role }: RoleRecord & { effectiveTitanPrivate?: boolean }) {
  const seed = starterRoles.find(item => item.name === role.name);
  return seed !== undefined && (Object.keys(role) as (keyof RoleRecord)[]).every(key => role[key] === seed[key]);
}

export const ROLE_COLOR_PATTERN = /^(pearl|obsidian|amber|cyan|indigo|rose|copper|gold|leaf|teal|blue|violet|emerald|orchid|slate|#[0-9a-fA-F]{6})$/;

const threadId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
// No transforms in RPC schemas: bb validates inputs live from the plain schema.
const teamName = z.string().min(1).max(TEAM_NAME_MAX).regex(/\S/);

const roleExecution = z.object({
  providerId: z.string().min(1).max(80),
  model: z.string().min(1).max(120).optional(),
}).strict();

const roleRecord = z.object({
  name: z.string(),
  displayName: z.string().optional(),
  description: z.string(),
  eyes: z.enum(ROLE_EYES).nullable(),
  shape: z.enum(ROLE_SHAPES).nullable().optional(),
  eyeColor: z.string().regex(EYE_COLOR_PATTERN).nullable().optional(),
  color: z.string().nullable(),
  execution: roleExecution.optional(),
  learning: z.boolean().optional(),
  titanPrivate: z.boolean().optional(),
  /** Server-derived effective privacy (canonical isTitanPrivate); never persisted. */
  effectiveTitanPrivate: z.boolean().optional(),
  home: threadId.optional(),
  roleId: z.string().uuid().optional(),
  isCoordinator: z.boolean().optional(),
  createdAt: z.number(),
}).strict();

const roleTaskRecord = z.object({ role: z.string(), origin: threadId.nullable(), createdAt: z.number() }).strict();

const deletionTarget = z.object({ role: teamName, expectedRoleId: z.string().min(1).max(64) }).strict();

export const botDefaultsContract = defineRpcContract({
  botHasLearning: { input: deletionTarget, output: z.boolean() },
  deleteBot: {
    input: deletionTarget.extend({ confirmed: z.literal(true), deleteLearning: z.boolean() }),
    output: z.enum(["deleted", "needsLearning"]),
  },
  assignmentDefault: {
    /** Null means where Chief's tasks run. */
    input: z.object({ projectId: z.string().nullable() }).strict(),
    output: z.union([roleExecution.extend({ reasoningLevel: z.string().optional() }), z.object({ problem: z.string() }).strict()]).nullable(),
  },
  titanStatus: {
    input: z.null(),
    output: z.object({
      state: z.enum(["ready", "sharing-off", "not-installed", "disabled"]),
    }).strict(),
  },
  updateBot: {
    input: z.object({
      role: teamName,
      displayName: teamName.optional(),
      description: z.string().max(ROLE_DESCRIPTION_MAX).optional(),
      shape: roleRecord.shape.shape,
      eyes: roleRecord.shape.eyes.optional(),
      eyeColor: roleRecord.shape.eyeColor,
      color: z.string().regex(ROLE_COLOR_PATTERN).nullable().optional(),
      expectedRoleId: z.string().min(1).max(64).optional(),
      execution: roleExecution.nullable().optional(),
      titanPrivate: z.boolean().optional(),
    }).strict(),
    output: roleRecord,
  },
});

export const creationsContract = defineRpcContract({
  listCrystalBots: {
    input: z.null(),
    output: z.array(z.object({
      name: z.string(), displayName: z.string(), color: z.string().nullable(),
      avatar: z.string().startsWith("/").nullable(), avatarStill: z.string().startsWith("/").nullable(),
      shape: z.string().nullable(),
      eyes: z.string().nullable(), eyeColor: z.string().nullable(), needsYou: z.boolean(),
      status: z.string(), threadId: threadId.nullable(), threadIds: z.array(threadId),
    }).strict()),
  },
});

export const teamContract = defineRpcContract({
  listRoles: {
    input: z.null(),
    // Legacy Chief has appearance settings but no stored role until migration.
    output: z.array(roleRecord.extend({ profileOnly: z.literal(true).optional() })).max(MAX_TEAM_ROLES),
    tags: () => ["team-roles"],
  },
  getSimpleMode: {
    input: z.null(),
    output: z.object({ on: z.boolean(), chiefThreadId: threadId.nullable(), animations: z.boolean() }).strict(),
    tags: () => ["simple-mode"],
  },
  /** The Chief's linked chat, oldest first, ending at the Chief working now. Empty when there is no Chief. */
  coordinatorChain: {
    input: z.null(),
    output: z.array(z.object({ threadId, providerId: z.string().nullable(), model: z.string().nullable() }).strict()),
    tags: () => ["simple-mode", "role-continuations"],
  },
  setSimpleMode: {
    input: z.object({ on: z.boolean() }).strict(),
    output: z.object({ on: z.boolean() }).strict(),
  },
  listTeamNames: {
    input: z.null(),
    output: z.record(threadId, z.string()),
    tags: () => ["team-names"],
  },
  // A role's whole history: every thread ever given to it, archived ones too.
  agentHistory: {
    input: z.object({ summaries: z.boolean().optional(), name: z.string().min(1).max(TEAM_NAME_MAX) }).strict(),
    output: z.object({
      threads: z.array(z.object({
        threadId,
        title: z.string(),
        archived: z.boolean(),
        updatedAt: z.number(),
        summary: z.string().nullable(),
      }).strict()),
    }).strict(),
    tags: () => ["team-names"],
  },
  /** One call for "create a new bot": a role with its look and, optionally, a first thread. */
  createAgent: {
    input: z.object({
      name: z.string().min(1).max(TEAM_NAME_MAX),
      description: z.string().max(ROLE_DESCRIPTION_MAX).optional(),
      eyes: z.enum(ROLE_EYES).optional(),
      shape: z.enum(ROLE_SHAPES).optional(),
      eyeColor: z.string().regex(EYE_COLOR_PATTERN).optional(),
      color: z.string().regex(ROLE_COLOR_PATTERN).optional(),
      execution: roleExecution.optional(),
      titanPrivate: z.boolean().optional(),
      firstTask: z.object({
        prompt: z.string().min(1).max(20000),
        title: z.string().max(200).optional(),
        projectId: z.string().min(1).max(128).optional(),
        providerId: z.string().max(80).optional(),
        model: z.string().max(120).optional(),
        reasoningLevel: z.string().max(40).optional(),
      }).strict().optional(),
    }).strict(),
    output: z.object({
      role: roleRecord,
      threadId: threadId.nullable(),
      firstTaskError: z.string().optional(),
    }).strict(),
  },
  setTeamName: {
    input: z.object({ threadId, name: teamName.nullable() }).strict(),
    output: z.object({ threadId, name: z.string().nullable() }).strict(),
  },
  /** Pick (or clear, with null) a bot's main chat. The thread must belong to that bot and be active. */
  setRoleHome: {
    input: z.object({ role: z.string().min(1).max(TEAM_NAME_MAX), threadId: threadId.nullable() }).strict(),
    output: z.object({ role: z.string(), home: threadId.nullable() }).strict(),
  },
  /** Chats started as explicit tasks (New task, Chief assignment), by thread id. */
  listRoleTasks: {
    input: z.null(),
    output: z.record(threadId, roleTaskRecord),
    tags: () => ["role-tasks"],
  },
  /** Remembered parents, "Not on team" marks and frozen roles: the resolver's other input. */
  listLineage: {
    input: z.null(),
    output: z.object({
      edges: z.record(threadId, threadId),
      optedOut: z.array(threadId),
      frozen: z.record(threadId, z.string()),
    }).strict(),
    tags: () => ["team-lineage"],
  },
  /** "Not on team" (true) stops a thread inheriting a role; false follows its parent again. */
  setNotOnTeam: {
    input: z.object({ threadId, off: z.boolean() }).strict(),
    output: z.object({ threadId, off: z.boolean() }).strict(),
  },
});

/** Last real turn/message event timestamp per thread (used for parented threads where BB does not bump latestAttentionAt). */
export const turnTimesContract = defineRpcContract({
  listLastTurnTimes: {
    input: z.object({ threadIds: z.array(threadId).max(60) }).strict(),
    output: z.record(threadId, z.number()),
    tags: () => ["thread-turn-times"],
  },
});

export interface RosterAgent {
  name: string;
  /** This agent's threads, the one that most needs attention first. */
  threads: PluginSidebarThread[];
}

export interface Roster {
  chief: PluginSidebarThread | null;
  /** The Chief's helpers that no agent owns: unassigned descendants of the Chief. */
  chiefThreads: PluginSidebarThread[];
  /** Builder, Researcher, Applications, Designer in that order, then custom names. */
  agents: RosterAgent[];
  /** Every other visible thread, tucked away under one collapsed row. */
  otherThreads: PluginSidebarThread[];
  /** Where each thread sits, including chats that can be revisited from a bot page. */
  placements: ReadonlyMap<string, Placement>;
}

/**
 * Latest read timestamp across a bot's visible threads (0 when none has been read).
 */
export function latestBotReadAt(threads: readonly PluginSidebarThread[]): number {
  let latest = 0;
  for (const thread of threads) {
    if ((thread.lastReadAt ?? 0) > latest) latest = thread.lastReadAt!;
  }
  return latest;
}

/** An unread result this old when its bot was last read has been passed over, so it stops lighting the bot. */
const PASSED_OVER_MS = 86_400_000;

/**
 * Whether an unread thread still counts for its bot, given `lastRead` (the latest read across the bot's chats).
 * Reading one chat doesn't hide what another finished within the day before it.
 * Only genuine never-run top-level creation markers stay quiet; parented finished chats stay unread.
 */
export function isFreshUnread(
  thread: PluginSidebarThread,
  lastRead: number,
  lastTurnTimes?: Readonly<Record<string, number>>,
): boolean {
  if (!thread.isUnread) return false;
  const recorded = childStatusTime(thread) || finiteTime(lastTurnTimes?.[thread.id]);
  const attentionAt = Math.max(finiteTime(thread.latestAttentionAt), recorded);
  if (
    thread.parentThreadId === null &&
    thread.status === "idle" &&
    thread.indicator === "unread-success" &&
    attentionAt <= thread.createdAt &&
    thread.updatedAt <= thread.createdAt
  ) {
    return false;
  }
  const effectiveAt = thread.parentThreadId !== null && !recorded && attentionAt <= thread.createdAt
    ? Math.max(attentionAt, finiteTime(thread.updatedAt))
    : attentionAt || finiteTime(thread.updatedAt);
  return lastRead === 0 || effectiveAt > lastRead - PASSED_OVER_MS;
}

/** Any unread failure stays amber until the user actually reads it. */
export function isUnreadFailure(thread: PluginSidebarThread): boolean {
  return thread.isUnread && (isFailed(thread) || thread.indicator === "unread-error");
}

/** Whether a thread has a status that should open its chat at the bot-row level. */
export function threadNeedsAction(thread: PluginSidebarThread): boolean {
  return (
    waitingForInput(thread) ||
    thread.queuedWork === "failed" ||
    thread.runtimeStatus === "waiting-for-host" ||
    isUnreadFailure(thread)
  );
}

/**
 * One attention order for every Simple mode group:
 * 0 needs you (a question or approval, a failed queued send, an unread failure),
 * 1 machine offline, 2 running (a queued message behind it is secondary),
 * 3 queued only, 4 everything else (including already-read stopped threads).
 */
export function attentionRank(thread: PluginSidebarThread): number {
  if (waitingForInput(thread) || thread.queuedWork === "failed" || isUnreadFailure(thread)) return 0;
  if (thread.runtimeStatus === "waiting-for-host") return 1;
  if (isRunning(thread)) return 2;
  if (thread.queuedWork === "waiting") return 3;
  return 4;
}

export function needsAttention(thread: PluginSidebarThread): boolean {
  return attentionRank(thread) === 0;
}

function attentionOrder(pinsFirst = false) {
  return (a: PluginSidebarThread, b: PluginSidebarThread): number => {
    const rankA = attentionRank(a);
    const rankB = attentionRank(b);
    const rank = rankA - rankB;
    if (rank !== 0) return rank;
    // Pins lead only among threads that need nothing (Other threads).
    if (pinsFirst && rankA === 4 && a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    return b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
  };
}

export type BotHome =
  /** The main chat, at its current writable part. */
  | { kind: "home"; thread: PluginSidebarThread }
  /** A main chat was chosen but is archived, hidden or no longer on this bot. Never silently replaced. */
  | { kind: "missing"; storedId: string; candidates: PluginSidebarThread[] }
  /** No main chat chosen yet. `candidates` are this bot's own top-level, non-task chats. */
  | { kind: "unset"; candidates: PluginSidebarThread[] };

/**
 * Where a bot's name goes. Attention order never moves it: a running or asking
 * task stays in the task list. `threads` are the bot's visible roster threads
 * (latest parts of linked chains); `continuations` maps an earlier part to its
 * latest part, as `roleContinuations` returns.
 */
export function resolveBotHome({ role, threads, continuations = {}, tasks = {}, placements }: {
  role: Pick<RoleRecord, "name" | "home">;
  threads: readonly PluginSidebarThread[];
  continuations?: Readonly<Record<string, string>>;
  tasks?: Readonly<Record<string, RoleTaskRecord>>;
  placements?: ReadonlyMap<string, Placement>;
}): BotHome {
  const own = new Set(threads.map((thread) => thread.id));
  // A chat started directly with the bot: not a task, not someone's helper, its own role.
  const candidates = threads.filter((thread) => !tasks[thread.id] && !thread.parentThreadId
    && !thread.isArchived && !thread.isHidden
    && (() => { const placement = placements?.get(thread.id); return placement?.kind !== "agent" || placement.source === "manual"; })());
  if (!role.home) return { kind: "unset", candidates };
  const current = continuations[role.home] ?? role.home;
  const thread = own.has(current) ? threads.find((candidate) => candidate.id === current) : undefined;
  // A saved pointer to a task (older data) is not honoured as the main chat.
  const isTask = Boolean(tasks[role.home] || tasks[current]);
  if (thread && !thread.isArchived && !thread.isHidden && !isTask) return { kind: "home", thread };
  return { kind: "missing", storedId: role.home, candidates };
}

/** Sidebar work order. A stable id breaks ties when updates arrive together. */
export function botWorkOrder(a: PluginSidebarThread, b: PluginSidebarThread): number {
  const rank = (thread: PluginSidebarThread) =>
    isRunning(thread) ? 0
      : waitingForInput(thread) ? 1
        : thread.queuedWork === "failed" ? 2
          : thread.runtimeStatus === "waiting-for-host" ? 3
            : 4;
  return rank(a) - rank(b) || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
}

/** The sidebar favours live work without changing the saved main chat. */
export function activeBotWork(threads: readonly PluginSidebarThread[]): PluginSidebarThread | undefined {
  return threads.filter((thread) => !thread.isArchived && !thread.isHidden &&
    (isRunning(thread) || waitingForInput(thread) || thread.queuedWork === "failed" || thread.runtimeStatus === "waiting-for-host")).sort(botWorkOrder)[0];
}

/** The chat a bot tile opens from outside its page or current chat. */
export function primaryBotChat(threads: readonly PluginSidebarThread[]): PluginSidebarThread | undefined {
  const rank = (thread: PluginSidebarThread) => waitingForInput(thread) ? 0 : isRunning(thread) ? 1 : 2;
  const [target] = [...threads].sort((a, b) =>
    rank(a) - rank(b) || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  return target;
}

function finiteTime(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

// BB advances this on child completion, even without attention. Metadata edits leave it alone.
function childStatusTime(thread: PluginSidebarThread): number {
  const at = finiteTime(thread.experimental_statusChangedAt);
  return thread.parentThreadId !== null && at > 0 && at >= thread.createdAt ? at : 0;
}

/** Legacy children without a usable native timestamp still need event history. */
export function parentedThreadsNeedingTurnTime(threads: readonly PluginSidebarThread[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const thread of threads) {
    if (
      thread.isArchived ||
      thread.isHidden ||
      thread.parentThreadId === null ||
      childStatusTime(thread) ||
      thread.latestAttentionAt > thread.createdAt ||
      thread.updatedAt <= thread.createdAt ||
      seen.has(thread.id)
    ) continue;
    seen.add(thread.id);
    ids.push(thread.id);
  }
  return ids.sort().slice(0, 60);
}

/** Visible threads belonging to a bot, excluding archived, hidden, and superseded continuation segments. */
export function eligibleBotThreads(
  threads: readonly PluginSidebarThread[],
  continuations: Readonly<Record<string, string>> = {},
): PluginSidebarThread[] {
  const visible = threads.filter((thread) => !thread.isArchived && !thread.isHidden);
  if (!visible.length) return [];
  const visibleIds = new Set(visible.map((thread) => thread.id));
  return visible.filter((thread) => {
    const latest = continuations[thread.id];
    return !latest || latest === thread.id || !visibleIds.has(latest);
  });
}

/**
 * Real conversation activity timestamp for latest-chat selection.
 * Uses real last-turn event times for parented threads (where BB does not bump latestAttentionAt),
 * ignores metadata-only `updatedAt` bumps on idle threads, and never uses `lastReadAt`.
 */
export function botConversationAt(
  thread: PluginSidebarThread,
  lastTurnTimes?: Readonly<Record<string, number>>,
): number {
  const recorded = childStatusTime(thread) || finiteTime(lastTurnTimes?.[thread.id]);
  const base = Math.max(finiteTime(thread.latestAttentionAt), finiteTime(thread.createdAt), recorded);
  const liveTurn = isRunning(thread) || waitingForInput(thread) || thread.queuedWork !== "none";
  return liveTurn ? Math.max(base, finiteTime(thread.updatedAt)) : base;
}

/** Deterministic newest-conversation order for a bot's eligible chats. */
export function compareLatestBotChat(
  a: PluginSidebarThread,
  b: PluginSidebarThread,
  lastTurnTimes?: Readonly<Record<string, number>>,
): number {
  return (
    Number(isRunning(b)) - Number(isRunning(a)) ||
    botConversationAt(b, lastTurnTimes) - botConversationAt(a, lastTurnTimes) ||
    finiteTime(b.updatedAt) - finiteTime(a.updatedAt) ||
    a.id.localeCompare(b.id)
  );
}

/** The actual latest eligible conversation for a bot, independent of saved `role.home` or `tasks`. */
export function latestBotChat(
  threads: readonly PluginSidebarThread[],
  continuations: Readonly<Record<string, string>> = {},
  lastTurnTimes?: Readonly<Record<string, number>>,
): PluginSidebarThread | undefined {
  const eligible = eligibleBotThreads(threads, continuations);
  if (!eligible.length) return undefined;
  let best = eligible[0]!;
  for (let index = 1; index < eligible.length; index += 1) {
    const candidate = eligible[index]!;
    if (compareLatestBotChat(candidate, best, lastTurnTimes) < 0) best = candidate;
  }
  return best;
}

/** The role a team name belongs to: a known role regardless of case, else the name as typed. */
export function agentNameFor(teamName: string | undefined | null, roles: readonly string[] = TEAM_PRESETS): string | null {
  const name = teamName?.trim();
  if (!name) return null;
  return roles.find((role) => role.toLocaleLowerCase() === name.toLocaleLowerCase()) ?? name;
}

/**
 * Simple mode's view of the same threads. The chief is the thread chosen in
 * settings when it is still around, else the first parent thread. Every
 * visible thread is placed by `resolvePlacements` (team-lineage.ts): its own
 * role, else its nearest ancestor's role, else the Chief's helpers, else
 * Other threads, so no thread is ever loose. The roles always show, even
 * with no work.
 */
export function deriveRoster({
  threads,
  parentsInOrder,
  chiefThreadId,
  teamNames,
  roles = TEAM_PRESETS,
  lineage = EMPTY_LINEAGE,
  earlierChiefIds = [],
  now = Date.now(),
}: {
  threads: readonly PluginSidebarThread[];
  parentsInOrder: readonly PluginSidebarThread[];
  chiefThreadId: string | null;
  teamNames: Readonly<Record<string, string>>;
  /** Role names in team order; roles always show, even with no threads. */
  roles?: readonly string[];
  /** Remembered parents and "Not on team" marks from the server. */
  lineage?: Lineage;
  /** Chiefs replaced by a Chief switch: their unassigned helpers stay with the Chief. */
  earlierChiefIds?: readonly string[];
  now?: number;
}): Roster {
  const visible = (thread: PluginSidebarThread | undefined): thread is PluginSidebarThread =>
    thread !== undefined && !thread.isArchived && !thread.isHidden;
  const chosen = chiefThreadId ? threads.find((thread) => thread.id === chiefThreadId) : undefined;
  const chief = visible(chosen) ? chosen : parentsInOrder.find(visible) ?? null;

  const placements = resolvePlacements({
    threads,
    teamNames,
    roleFor: (name) => agentNameFor(name, roles),
    chiefThreadId: chief?.id ?? null,
    edges: lineage.edges,
    optedOut: new Set(lineage.optedOut),
    chiefChatIds: new Set(earlierChiefIds),
  });
  const byAgent = new Map<string, PluginSidebarThread[]>(roles.map((name) => [name, []]));
  const chiefThreads: PluginSidebarThread[] = [];
  const otherThreads: PluginSidebarThread[] = [];
  for (const thread of threads) {
    if (!visible(thread) || thread.id === chief?.id) continue;
    const placement = placements.get(thread.id) ?? { kind: "other" as const };
    if (placement.kind === "chief") {
      if (!byAgent.has("Chief")) byAgent.set("Chief", []);
      byAgent.get("Chief")!.push(thread);
    } else if (placement.kind === "agent") byAgent.set(placement.agent, [...(byAgent.get(placement.agent) ?? []), thread]);
    else if (placement.kind === "chief-helper") chiefThreads.push(thread);
    else otherThreads.push(thread);
  }
  // Names given to threads that aren't roles still show, after the roles.
  const custom = [...byAgent.keys()].filter((name) => !roles.includes(name)).sort((a, b) => a.localeCompare(b));
  const agents = [...roles, ...custom].map((name) => ({ name, threads: byAgent.get(name)!.sort(attentionOrder()) }));
  return {
    chief,
    chiefThreads: chiefThreads.sort(attentionOrder()),
    agents,
    otherThreads: otherThreads.sort(attentionOrder(true)),
    placements,
  };
}
