import type { BbPluginApi, ExperimentalPluginRpcHandlerContext } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { runningProgressContract, type RunningProgressItem, type RunProgress } from "./running-progress-contract";
import type { Placement } from "../team/team-lineage";
import type { RoleRecord } from "../team/team";
import { STALE_AFTER_MS } from "../chat/thread-groups";

const KV_PREFIX = "run-progress:";
const PAGE_LIMIT = 200;
const BG_EVENT_LIMIT_NUM = 100;
const BG_EVENT_LIMIT = String(BG_EVENT_LIMIT_NUM);
const MAX_BG_PAGES = 5;
const RUNNING_DISPLAY_STATUSES = new Set(["active", "starting", "stopping", "provisioning"]);
const PROGRESS_EVENT_TYPES = [
  "turn/started",
  "turn/completed",
  "turn/plan/updated",
  "item/started",
  "item/backgroundTask/progress",
  "item/backgroundTask/completed",
] as const;

const storedRunSchema = z.object({
  runStartedAt: z.number().finite().nullable(),
  runStartedSource: z.enum(["background", "turn", "estimated"]).nullable().default(null),
  turnSeq: z.number().int().nonnegative().nullable().default(null),
  turnId: z.string().nullable().default(null),
  completed: z.number().int().min(0).nullable(),
  total: z.number().int().min(1).nullable(),
  cursor: z.number().int().nonnegative().default(0),
  projectId: z.string().nullable().default(null),
}).strict();
type StoredRun = z.infer<typeof storedRunSchema>;

const planStepSchema = z.object({
  status: z.enum(["active", "completed", "failed", "pending"]).optional(),
});

const planPayloadSchema = z.union([
  z.object({ plan: z.array(planStepSchema) }),
  z.object({
    item: z.object({
      type: z.literal("planSteps"),
      steps: z.array(planStepSchema),
    }),
  }),
]);

const bgTaskItemSchema = z.object({
  item: z.object({
    id: z.string().optional(),
    type: z.string().optional(),
    script: z.object({
      startedAt: z.number().finite(),
    }).optional(),
  }),
});

function extractPlanSteps(data: unknown): Array<z.infer<typeof planStepSchema>> | null {
  const parsed = planPayloadSchema.safeParse(data);
  if (!parsed.success) return null;
  return "plan" in parsed.data ? parsed.data.plan : parsed.data.item.steps;
}

function extractBgTaskMeta(data: unknown): { id: string | null; itemType: string | null; startedAt: number | null } {
  const parsed = bgTaskItemSchema.safeParse(data);
  if (!parsed.success) return { id: null, itemType: null, startedAt: null };
  return {
    id: parsed.data.item.id ?? null,
    itemType: parsed.data.item.type ?? null,
    startedAt: parsed.data.item.script?.startedAt ?? null,
  };
}

function toProgress(record: Pick<StoredRun, "completed" | "total">): RunProgress {
  if (record.total !== null && record.total > 0 && record.completed !== null) {
    return {
      kind: "determinate",
      completed: Math.max(0, Math.min(record.total, record.completed)),
      total: record.total,
    };
  }
  return { kind: "indeterminate" };
}

type ServerThreadLike = {
  hasPendingInteraction?: boolean;
  runtime: { displayStatus: string };
  activeBackgroundAgentCount?: number;
  activeBackgroundCommandCount?: number;
  activePlanModeCount?: number;
  activeWorkflowCount?: number;
  activity?: {
    activeBackgroundAgentCount?: number;
    activeBackgroundCommandCount?: number;
    activePlanModeCount?: number;
    activeWorkflowCount?: number;
  };
};

/** Agents and workflows still working after the turn. A leftover command may just be a server, so it is not one of them. */
export function hasActiveAgents(thread: ServerThreadLike): boolean {
  return [thread, thread.activity].some((from) => (from?.activeBackgroundAgentCount ?? 0) > 0 || (from?.activeWorkflowCount ?? 0) > 0);
}

function hasActiveBackgroundWork(thread: ServerThreadLike): boolean {
  const act = thread.activity;
  return (
    hasActiveAgents(thread) ||
    (thread.activeBackgroundCommandCount ?? 0) > 0 ||
    (thread.activePlanModeCount ?? 0) > 0 ||
    (act?.activeBackgroundCommandCount ?? 0) > 0 ||
    (act?.activePlanModeCount ?? 0) > 0
  );
}

/** Matches client `isRunning`: active/starting/stopping/provisioning OR any live background activity count > 0. */
function isServerThreadRunning(thread: ServerThreadLike): boolean {
  if (thread.hasPendingInteraction || thread.runtime.displayStatus === "waiting-for-host") return false;
  return RUNNING_DISPLAY_STATUSES.has(thread.runtime.displayStatus) || hasActiveBackgroundWork(thread);
}

function sameRunState(a: StoredRun | undefined, b: StoredRun): boolean {
  if (!a) return false;
  return a.runStartedAt === b.runStartedAt && a.completed === b.completed && a.total === b.total;
}

function turnIdOf(event: { scope?: { kind?: string; turnId?: string } } | null | undefined): string | null {
  return event?.scope?.kind === "turn" && typeof event.scope.turnId === "string" ? event.scope.turnId : null;
}

interface TeamSnapshot {
  placements: ReadonlyMap<string, Placement>;
  roles: readonly RoleRecord[];
  optedOut: readonly string[];
  teamNames: Readonly<Record<string, string>>;
  edges: Readonly<Record<string, string>>;
  chiefId: string | null;
}

export interface RunningProgressDeps {
  review?: (writer: string) => Promise<{stage: string; reviewer?: string} | null>;
  isPublicChat?: (id: string) => Promise<boolean>;
  snapshotTeam: (parents: ReadonlyMap<string, string | null>) => Promise<TeamSnapshot>;
  isPrivateRole: (role: Pick<RoleRecord, "name" | "titanPrivate">) => Promise<boolean>;
  now?: () => number;
}

/**
 * Event-driven, privacy-safe running progress tracker for personal BB.
 * - Zero polling, zero per-chat body scans, zero AI calls.
 * - Persists only numeric run-start, turn provenance, and milestone counts (never message or step text).
 * - Scoped to personal BB (single-user host per @get-bb/plugin-sdk): enforces client caller,
 *   authenticated user context, and project existence; fails closed on read/lookup errors.
 * - Paginates completely through all project threads without silent truncation.
 * - Reconciles persisted KV records against lifecycle events on boot/restart; on transient
 *   history-read failure suppresses stale progress immediately and retries on the next read.
 */
export function registerRunningProgress(bb: BbPluginApi, deps: RunningProgressDeps) {
  const now = deps.now ?? Date.now;
  const kv = bb.storage.kv;
  type ListedEvent = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["events"]["list"]>>[number];
  const eventHistory = new Map<string, { started: ListedEvent | null; completed: ListedEvent | null; plan: ListedEvent | null; bg: ListedEvent[]; truncated: boolean }>();
  const cache = new Map<string, StoredRun>();
  const hydratedThisBoot = new Set<string>();
  const pendingWrites = new Map<string, Promise<void>>();
  const inflightEvents = new Map<string, Promise<void>>();
  const pendingSeq = new Map<string, number>();
  const lastSnapshotIdsByProject = new Map<string, Set<string>>();

  function invalidate() {
    bb.rpc.experimental_invalidate(["running-progress"]);
  }

  function serialize(threadId: string, fn: () => Promise<void>): Promise<void> {
    const prev = pendingWrites.get(threadId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    pendingWrites.set(threadId, next);
    void next
      .catch((error: unknown) => bb.log.warn(`Running progress (${threadId}): ${String(error)}`))
      .finally(() => {
        if (pendingWrites.get(threadId) === next) pendingWrites.delete(threadId);
      });
    return next;
  }

  async function readStored(threadId: string): Promise<StoredRun | null> {
    const hit = cache.get(threadId);
    if (hit) return hit;
    const raw = await kv.get<unknown>(KV_PREFIX + threadId);
    const parsed = storedRunSchema.safeParse(raw);
    if (!parsed.success) return null;
    cache.set(threadId, parsed.data);
    return parsed.data;
  }

  async function writeStored(threadId: string, record: StoredRun) {
    const prev = cache.get(threadId);
    cache.set(threadId, record);
    await kv.set(KV_PREFIX + threadId, record);
    if (!sameRunState(prev, record)) invalidate();
  }

  async function clearStored(threadId: string) {
    pendingSeq.delete(threadId);
    eventHistory.delete(threadId);
    hydratedThisBoot.delete(threadId);
    const existed = cache.delete(threadId);
    const raw = existed ? true : (await kv.get<unknown>(KV_PREFIX + threadId)) !== undefined;
    if (raw) {
      await kv.delete(KV_PREFIX + threadId);
      invalidate();
    }
  }

  /**
   * Enforces personal-BB caller boundary:
   * - Requires a `client` caller (blocks cross-plugin scraping).
   * - Requires a non-empty authenticated `experimental_user.id`.
   * - Verifies `projectId` exists on this BB server (including `proj_personal`).
   * Note: per-user project ACLs for multi-user hosts are outside the current @get-bb/plugin-sdk contract.
   */
  async function authorizeCaller(projectId: string, context?: ExperimentalPluginRpcHandlerContext): Promise<boolean> {
    if (!context) return false;
    if (context.experimental_caller?.kind !== "client") return false;
    if (!context.experimental_user?.id?.trim()) return false;

    if (bb.sdk.projects?.list) {
      try {
        const list = await bb.sdk.projects.list({ includePersonal: true }) as unknown as Array<{ id: string }>;
        if (!Array.isArray(list) || !list.some((p) => p.id === projectId)) return false;
      } catch {
        return false;
      }
    } else if (bb.sdk.projects?.get) {
      try {
        await bb.sdk.projects.get({ projectId });
      } catch {
        return false;
      }
    }
    return true;
  }

  /**
   * Hydrates run start time and latest structured plan counts for a running thread
   * using ONLY lifecycle/plan/background-task metadata (never reading message bodies or step text).
   * Returns `ok: false` on history-read failure so callers can suppress stale progress immediately
   * and retry reconciliation cleanly on recovery.
   */
  async function hydrateFromEvents(
    threadId: string,
    afterSeq = 0,
    projectId: string | null = null,
    options: { allowOlderTurnStart?: boolean; foregroundIdle?: boolean } = {},
  ): Promise<{ record: StoredRun; ok: boolean }> {
    const priorHistory = afterSeq > 0 ? eventHistory.get(threadId) : undefined;
    if (!priorHistory) afterSeq = 0;
    const existing = await readStored(threadId);
    let runStartedAt = existing?.runStartedAt ?? null;
    let runStartedSource = existing?.runStartedSource ?? null;
    let turnSeq = existing?.turnSeq ?? null;
    let turnId = existing?.turnId ?? null;
    let completed = existing?.completed ?? null;
    let total = existing?.total ?? null;
    let cursor = Math.max(existing?.cursor ?? 0, afterSeq);
    const resolvedProjectId = projectId ?? existing?.projectId ?? null;

    try {
      const query = { threadId, order: "desc" as const, ...(afterSeq > 0 ? { afterSeq: String(afterSeq) } : {}) };
      const latest = async (type: "turn/started" | "turn/completed" | "turn/plan/updated"): Promise<ListedEvent | null> =>
        (await bb.sdk.threads.events.list({ ...query, types: [type], limit: "1" }))[0] ?? null;
      let [startedEvent, completedEvent, planEvent] = await Promise.all([
        latest("turn/started"), latest("turn/completed"), latest("turn/plan/updated"),
      ]);
      const background = { ...query, types: ["item/started", "item/backgroundTask/progress", "item/backgroundTask/completed"] as const };

      // Page backwards through real backgroundTask lifecycle events (item/started where
      // item.type === "backgroundTask", optional item/backgroundTask/progress, and
      // item/backgroundTask/completed) up to MAX_BG_PAGES so regular tool/message events
      // don't push out surviving tasks, while detecting truncation cleanly.
      const bgEvents: ListedEvent[] = [];
      let bgHistoryTruncated = false;
      let beforeSeq: number | undefined = undefined;
      for (let pageIdx = 0; pageIdx < MAX_BG_PAGES; pageIdx += 1) {
        const page = await bb.sdk.threads.events.list({
          ...background, limit: BG_EVENT_LIMIT, ...(beforeSeq !== undefined ? { beforeSeq: String(beforeSeq) } : {}),
        });
        bgEvents.push(...page);
        if (page.length < BG_EVENT_LIMIT_NUM) break;
        const oldestSeq = page[page.length - 1]?.seq;
        if (oldestSeq === undefined || (beforeSeq !== undefined && oldestSeq >= beforeSeq)) {
          bgHistoryTruncated = true;
          break;
        }
        beforeSeq = oldestSeq;
        if (pageIdx === MAX_BG_PAGES - 1) {
          // Single 1-event lookahead with the exact same filters and exclusive beforeSeq cursor
          // distinguishes exact 500-event complete history from true truncation (501+ events).
          const probe = await bb.sdk.threads.events.list({ ...background, beforeSeq: String(oldestSeq), limit: "1" });
          if (probe.length > 0) bgHistoryTruncated = true;
        }
      }

      if (priorHistory) {
        startedEvent ??= priorHistory.started;
        completedEvent ??= priorHistory.completed;
        planEvent ??= priorHistory.plan;
        bgEvents.push(...priorHistory.bg);
        bgEvents.sort((a, b) => b.seq - a.seq);
        if (bgEvents.length > MAX_BG_PAGES * BG_EVENT_LIMIT_NUM) {
          bgEvents.length = MAX_BG_PAGES * BG_EVENT_LIMIT_NUM;
          bgHistoryTruncated = true;
        }
        bgHistoryTruncated ||= priorHistory.truncated;
      }
      // Retain only the fields used for reconciliation, never event text or script bodies.
      const compact = (event: ListedEvent): ListedEvent => {
        const meta = extractBgTaskMeta(event.data);
        const steps = extractPlanSteps(event.data);
        return { ...event, data: steps ? { plan: steps } : { item: {
          ...(meta.id ? { id: meta.id } : {}),
          ...(meta.itemType ? { type: meta.itemType } : {}),
          ...(meta.startedAt !== null ? { script: { startedAt: meta.startedAt } } : {}),
        } } } as ListedEvent;
      };
      eventHistory.set(threadId, { started: startedEvent && compact(startedEvent), completed: completedEvent && compact(completedEvent), plan: planEvent && compact(planEvent), bg: bgEvents.map(compact), truncated: bgHistoryTruncated });

      for (const ev of [startedEvent, completedEvent, planEvent, ...bgEvents]) {
        if (ev) cursor = Math.max(cursor, ev.seq);
      }

      const startTurnId = turnIdOf(startedEvent);
      const endTurnId = turnIdOf(completedEvent);
      const foregroundRunning = Boolean(
        startedEvent && (!completedEvent || startedEvent.seq > completedEvent.seq),
      );
      const foregroundCompleted = Boolean(
        completedEvent && (!startedEvent || completedEvent.seq > startedEvent.seq),
      );

      // Reconcile the exact set of still-active background tasks by task ID across turns.
      // Primary live BB signal: item/started with data.item.type === "backgroundTask" (createdAt),
      // optionally refined by item/backgroundTask/progress script.startedAt, minus item/backgroundTask/completed IDs.
      const completedBgIds = new Set<string>();
      for (const ev of bgEvents) {
        if (ev.type === "item/backgroundTask/completed") {
          const meta = extractBgTaskMeta(ev.data);
          if (meta.id) completedBgIds.add(meta.id);
        }
      }
      const activeBgStarts = new Map<string, number>();
      let unnamedActiveBgStart: number | null = null;
      for (const ev of bgEvents) {
        if (ev.type === "item/started") {
          const meta = extractBgTaskMeta(ev.data);
          if (meta.itemType !== "backgroundTask") continue;
          const startTs = meta.startedAt ?? (Number.isFinite(ev.createdAt) ? ev.createdAt : null);
          if (startTs === null) continue;
          if (meta.id) {
            if (completedBgIds.has(meta.id)) continue;
            const prev = activeBgStarts.get(meta.id);
            if (prev === undefined || startTs < prev) activeBgStarts.set(meta.id, startTs);
          } else if (completedBgIds.size === 0) {
            if (unnamedActiveBgStart === null || startTs < unnamedActiveBgStart) unnamedActiveBgStart = startTs;
          }
        } else if (ev.type === "item/backgroundTask/progress") {
          const meta = extractBgTaskMeta(ev.data);
          if (meta.startedAt === null) continue;
          if (meta.id) {
            if (completedBgIds.has(meta.id)) continue;
            const prev = activeBgStarts.get(meta.id);
            if (prev === undefined || meta.startedAt < prev) activeBgStarts.set(meta.id, meta.startedAt);
          } else if (completedBgIds.size === 0) {
            if (unnamedActiveBgStart === null || meta.startedAt < unnamedActiveBgStart) unnamedActiveBgStart = meta.startedAt;
          }
        }
      }
      let activeBgStartedAt: number | null = unnamedActiveBgStart;
      for (const start of activeBgStarts.values()) {
        if (activeBgStartedAt === null || start < activeBgStartedAt) activeBgStartedAt = start;
      }

      if (foregroundRunning && startedEvent && Number.isFinite(startedEvent.createdAt)) {
        const isNewerThanRecorded = turnSeq === null || startedEvent.seq > turnSeq;
        const canAdopt =
          options.allowOlderTurnStart !== false
            ? (runStartedAt === null || runStartedSource !== "turn" || isNewerThanRecorded)
            : (isNewerThanRecorded && startedEvent.createdAt >= (existing?.runStartedAt ?? 0) - 60_000);
        if (canAdopt) {
          runStartedAt = startedEvent.createdAt;
          runStartedSource = "turn";
          turnSeq = startedEvent.seq;
          turnId = startTurnId;
          if (!planEvent || planEvent.seq < startedEvent.seq) {
            completed = null;
            total = null;
          }
        }
      } else if (foregroundCompleted && completedEvent && options.allowOlderTurnStart !== false) {
        // Foreground turn completed while background work continues:
        // 1. NEVER inherit a completed foreground turn's plan (e.g. 1/1).
        if (!planEvent || planEvent.seq <= completedEvent.seq) {
          completed = null;
          total = null;
        }
        // 2. Honest elapsed start time for continuing background work:
        //    - Establish completeness FIRST: if the bounded background-task history window was
        //      truncated, an older still-active task may be unseen -> fail closed to unknown (null)
        //      even when 1 or more newer active tasks are visible inside the truncated window.
        //    - Only when history is complete, prefer the oldest proven still-active background
        //      task's start, else preserve the matching launching turn's start.
        if (bgHistoryTruncated) {
          runStartedAt = null;
          runStartedSource = null;
          turnSeq = completedEvent.seq;
          turnId = endTurnId;
        } else if (activeBgStartedAt !== null) {
          runStartedAt = activeBgStartedAt;
          runStartedSource = "background";
          turnSeq = completedEvent.seq;
          turnId = endTurnId;
        } else if (startedEvent && Number.isFinite(startedEvent.createdAt)) {
          const sameTurn = !startTurnId || !endTurnId || startTurnId === endTurnId;
          if (sameTurn) {
            runStartedAt = startedEvent.createdAt;
            runStartedSource = "turn";
            turnSeq = completedEvent.seq;
            turnId = endTurnId ?? startTurnId;
          } else {
            runStartedAt = null;
            runStartedSource = null;
            turnSeq = completedEvent.seq;
            turnId = endTurnId;
          }
        } else {
          // No turn/started in fetched window (e.g. incremental afterSeq > 0):
          // keep existing start ONLY if turnId is proven identical to completedEvent's turnId.
          const provenSameTurn =
            existing?.runStartedSource === "turn" &&
            existing.runStartedAt !== null &&
            existing.turnId !== null &&
            endTurnId !== null &&
            existing.turnId === endTurnId;
          if (provenSameTurn) {
            runStartedAt = existing.runStartedAt;
            runStartedSource = "turn";
            turnSeq = completedEvent.seq;
            turnId = endTurnId;
          } else {
            runStartedAt = null;
            runStartedSource = null;
            turnSeq = completedEvent.seq;
            turnId = endTurnId;
          }
        }
      } else if (bgHistoryTruncated && options.foregroundIdle === true) {
        // Bounded history truncated while background-only work continues -> fail closed to unknown.
        runStartedAt = null;
        runStartedSource = null;
      } else if (!bgHistoryTruncated && activeBgStartedAt !== null && (runStartedAt === null || options.foregroundIdle === true)) {
        // When history is complete and foreground work is idle (background-only) or start time was unknown,
        // adopt the oldest active background task's start so warm incremental events converge with cold load.
        runStartedAt = activeBgStartedAt;
        runStartedSource = "background";
      }

      if (planEvent) {
        const belongsToCurrentRun = foregroundRunning
          ? planEvent.seq >= startedEvent!.seq
          : foregroundCompleted
            ? planEvent.seq > completedEvent!.seq
            : true;
        if (belongsToCurrentRun) {
          const steps = extractPlanSteps(planEvent.data);
          if (steps && steps.length > 0) {
            total = steps.length;
            completed = steps.filter((entry) => entry.status === "completed").length;
          } else if (steps) {
            completed = null;
            total = null;
          }
        }
      }
    } catch (error) {
      bb.log.warn(`Running progress hydrate (${threadId}): ${String(error)}`);
      return {
        record: { runStartedAt: null, runStartedSource: null, turnSeq, turnId, completed: null, total: null, cursor, projectId: resolvedProjectId },
        ok: false,
      };
    }

    return {
      record: { runStartedAt, runStartedSource, turnSeq, turnId, completed, total, cursor, projectId: resolvedProjectId },
      ok: true,
    };
  }

  bb.events.on("thread.active", ({ thread }) => {
    const startedAt = now();
    void serialize(thread.id, async () => {
      const existing = await readStored(thread.id);
      const next: StoredRun = {
        runStartedAt: startedAt,
        runStartedSource: "estimated",
        turnSeq: existing?.turnSeq ?? null,
        turnId: null,
        completed: null,
        total: null,
        cursor: existing?.cursor ?? 0,
        projectId: thread.projectId ?? existing?.projectId ?? null,
      };
      hydratedThisBoot.add(thread.id);
      await writeStored(thread.id, next);
      const { record: hydrated, ok } = await hydrateFromEvents(thread.id, 0, next.projectId, { allowOlderTurnStart: false });
      if (ok && (!sameRunState(next, hydrated) || hydrated.runStartedSource !== next.runStartedSource || hydrated.turnId !== next.turnId)) {
        await writeStored(thread.id, hydrated);
      }
    });
  });

  bb.events.on("thread.idle", ({ thread }) => {
    if (hasActiveBackgroundWork(thread)) {
      // Foreground turn ended while background work continues:
      // reconcile full history immediately so any surviving older background script's start
      // is restored (converging warm & cold paths) while clearing finished foreground plan counts.
      void serialize(thread.id, async () => {
        const existing = await readStored(thread.id);
        const projectId = thread.projectId ?? existing?.projectId ?? null;
        const { record: hydrated, ok } = await hydrateFromEvents(thread.id, 0, projectId, { foregroundIdle: true });
        if (!ok) {
          hydratedThisBoot.delete(thread.id);
          invalidate();
          return;
        }
        const next: StoredRun = {
          ...hydrated,
          completed: null,
          total: null,
          projectId,
        };
        hydratedThisBoot.add(thread.id);
        await writeStored(thread.id, next);
        invalidate();
      });
      return;
    }
    void serialize(thread.id, () => clearStored(thread.id));
  });

  for (const eventName of ["thread.failed", "thread.archived", "thread.deleted"] as const) {
    bb.events.on(eventName, ({ thread }) => {
      void serialize(thread.id, () => clearStored(thread.id));
    });
  }

  bb.events.on("interaction.pending", () => {
    invalidate();
  });

  function scheduleEventHydration(threadId: string, sequence: number, projectId: string | null, foregroundIdle: boolean, forceInvalidate = false) {
    pendingSeq.set(threadId, Math.max(pendingSeq.get(threadId) ?? 0, sequence));
    if (inflightEvents.has(threadId)) return;

    const runHydration = () => {
      const targetSeq = pendingSeq.get(threadId) ?? 0;
      pendingSeq.delete(threadId);
      const task = serialize(threadId, async () => {
        const existing = await readStored(threadId);
        const lastCursor = existing?.cursor ?? 0;
        if (hydratedThisBoot.has(threadId) && targetSeq <= lastCursor) {
          if (forceInvalidate) invalidate();
          return;
        }
        const { record: next, ok } = await hydrateFromEvents(threadId, hydratedThisBoot.has(threadId) ? lastCursor : 0, projectId, { foregroundIdle });
        if (!ok) {
          // Transient failure: mark thread unreconciled so stale progress is suppressed
          // immediately and the next snapshot/event after recovery rehydrates cleanly.
          hydratedThisBoot.delete(threadId);
          invalidate();
          return;
        }
        next.cursor = Math.max(next.cursor, targetSeq);
        hydratedThisBoot.add(threadId);
        const prev = cache.get(threadId);
        await writeStored(threadId, next);
        if (forceInvalidate && sameRunState(prev, next)) invalidate();
      }).finally(() => {
        if (inflightEvents.get(threadId) === task) {
          inflightEvents.delete(threadId);
          const trailing = pendingSeq.get(threadId);
          if (trailing !== undefined && trailing > (cache.get(threadId)?.cursor ?? 0)) {
            runHydration();
          }
        }
      });
      inflightEvents.set(threadId, task);
    };

    runHydration();
  }

  bb.events.on("experimental_thread.events", ({ thread, sequence }) => {
    if (!isServerThreadRunning(thread)) return;
    const projectSet = thread.projectId ? lastSnapshotIdsByProject.get(thread.projectId) : undefined;
    const missingFromSnapshot = !projectSet || !projectSet.has(thread.id);
    const foregroundIdle = !RUNNING_DISPLAY_STATUSES.has(thread.runtime.displayStatus);
    scheduleEventHydration(thread.id, sequence, thread.projectId ?? null, foregroundIdle, missingFromSnapshot);
  });

  async function listRunningProjectThreads(projectId: string, signal?: AbortSignal) {
    type ListedThread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];
    const running: ListedThread[] = [];
    const idle = new Set<string>();
    const parentOf = new Map<string, string | null>();
    const visible = new Set<string>();
    for (let offset = 0; ; offset += PAGE_LIMIT) {
      if (signal?.aborted) throw new Error("Request aborted");
      const page = await bb.sdk.threads.list({
        projectId,
        archived: false,
        limit: PAGE_LIMIT,
        offset,
        ...(signal ? { signal } : {}),
      });
      for (const thread of page) {
        if (thread.projectId !== projectId) continue;
        if (thread.archivedAt || thread.deletedAt) continue;
        parentOf.set(thread.id, thread.parentThreadId ?? null);
        if (thread.parentThreadId !== null && thread.parentNotifications === "off") {
          if (thread.visibility !== "hidden" && isServerThreadRunning(thread)) running.push(thread);
          continue;
        }
        if (thread.visibility !== "hidden") visible.add(thread.id);
        // Result cards still need progress while a running chat is hidden from the sidebar.
        if (isServerThreadRunning(thread)) running.push(thread);
        else if (thread.visibility !== "hidden") idle.add(thread.id);
      }
      if (page.length < PAGE_LIMIT) break;
    }
    return { running, idle, parentOf, visible };
  }

  bb.rpc.register(runningProgressContract, {
    async snapshot({ projectId }, context) {
      const observedAt = now();
      if (!(await authorizeCaller(projectId, context))) {
        return { items: [], observedAt };
      }

      const { running: runningThreads, idle, parentOf, visible } = await listRunningProjectThreads(projectId, context?.experimental_signal);
      // Keep stale-record cleanup below, even when no role or privacy reads are needed.
      const { placements, roles, optedOut: optedOutList, teamNames, edges, chiefId }: TeamSnapshot = runningThreads.length
        ? await deps.snapshotTeam(parentOf)
        : { placements: new Map(), roles: [], optedOut: [], teamNames: {}, edges: {}, chiefId: null };
      const optedOut = new Set(optedOutList);
      const roleByName = new Map(roles.map((role) => [role.name, role]));
      const roleByLower = new Map(roles.map((role) => [role.name.toLocaleLowerCase(), role]));
      const privateCache = new Map<string, boolean>();

      async function roleIsPrivate(roleName: string): Promise<boolean> {
        const hit = privateCache.get(roleName);
        if (hit !== undefined) return hit;
        const record = roleByName.get(roleName);
        if (!record) {
          privateCache.set(roleName, true);
          return true;
        }
        const priv = await deps.isPrivateRole(record).catch(() => true);
        privateCache.set(roleName, priv);
        return priv;
      }

      // Walk the full ancestor chain so a child reassigned to a public bot under a private,
      // opted-out, or missing-role ancestor never leaks in the server snapshot.
      async function hasPrivateAncestor(threadId: string): Promise<boolean> {
        const seen = new Set<string>();
        let current: string | null = threadId;
        while (current && current !== chiefId) {
          if (seen.has(current) || seen.size >= 64 || optedOut.has(current)) return true;
          seen.add(current);
          if (placements.get(current)?.kind === "chief") break;
          const assigned = teamNames[current]?.trim().toLocaleLowerCase();
          if (assigned) {
            const role = roleByLower.get(assigned);
            if (!role || await roleIsPrivate(role.name)) return true;
          }
          const ancestorPlacement = placements.get(current);
          if (ancestorPlacement?.kind === "agent" && await roleIsPrivate(ancestorPlacement.agent)) return true;
          if (parentOf.has(current)) {
            current = parentOf.get(current) ?? edges[current] ?? null;
          } else if (edges[current]) {
            current = edges[current] ?? null;
          } else if (typeof bb.sdk.threads.get === "function") {
            try {
              const row = await bb.sdk.threads.get({ threadId: current });
              const nextParent = row?.parentThreadId ?? null;
              parentOf.set(current, nextParent);
              current = nextParent;
            } catch {
              return true;
            }
          } else {
            current = null;
          }
        }
        return false;
      }

      const activeIds = new Set<string>();
      const items: RunningProgressItem[] = [];
      const idleParentIds = new Set<string>();

      async function permitted(id: string) {
        const placement = placements.get(id);
        if (!placement || placement.kind === "other" || optedOut.has(id)) return false;
        if (placement.kind === "agent" && await roleIsPrivate(placement.agent)) return false;
        return !(await hasPrivateAncestor(id));
      }

      for (const thread of runningThreads) {
        if (observedAt - thread.updatedAt >= STALE_AFTER_MS || !await permitted(thread.id)) continue;

        // Notifications stay off to prevent a second verdict alert. Only a live
        // assignment can authorize this exception, never a title or role alone.
        const writer = thread.parentThreadId;
        const review = writer !== null && thread.parentNotifications === "off";
        if (review) {
          const placement = placements.get(thread.id);
          if (placement?.kind !== "agent" || placement.source !== "manual" || placement.agent.toLowerCase() !== "reviewer") continue;
          const job = await deps.review?.(writer).catch(() => null);
          if (job?.stage !== "assigned" || job.reviewer !== thread.id || writer === thread.id) continue;
          let ancestor: string | null = writer;
          let allowed = await deps.isPublicChat?.(thread.id).catch(() => false);
          for (let depth = 0; allowed && ancestor && depth < 64; depth++) {
            allowed = visible.has(ancestor) && await deps.isPublicChat?.(ancestor).catch(() => false);
            if (placements.get(ancestor)?.kind === "chief") { ancestor = null; break; }
            ancestor = parentOf.get(ancestor) ?? edges[ancestor] ?? null;
          }
          if (!allowed || ancestor) continue;
        }

        // Only disclose contiguous idle ancestors of authorized runs. A running
        // ancestor handles its own chain. No history or KV reads for idle chats.
        let current = thread.id;
        for (let depth = 0; depth < 64 && placements.get(current)?.kind !== "chief"; depth++) {
          const parent = parentOf.get(current) ?? edges[current];
          if (!parent || !idle.has(parent) || idleParentIds.has(parent) || !await permitted(parent)) break;
          idleParentIds.add(parent);
          current = parent;
        }
        activeIds.add(thread.id);

        let stored = await readStored(thread.id);
        let hydrateOk = true;
        // Reconcile on cold start OR first snapshot after plugin/server restart with full
        // history provenance (afterSeq = 0). On transient read error, suppress stale progress
        // immediately and leave hydratedThisBoot unset so recovery rehydrates on the next read.
        if (!stored || !hydratedThisBoot.has(thread.id)) {
          await serialize(thread.id, async () => {
            if (hydratedThisBoot.has(thread.id) && await readStored(thread.id)) return;
            const { record: hydrated, ok } = await hydrateFromEvents(thread.id, 0, projectId);
            if (!ok) {
              hydrateOk = false;
              return;
            }
            hydratedThisBoot.add(thread.id);
            cache.set(thread.id, hydrated);
            await kv.set(KV_PREFIX + thread.id, hydrated);
          });
          stored = hydrateOk ? await readStored(thread.id) : null;
        }

        const stage = review ? undefined : (await deps.review?.(thread.id).catch(() => null))?.stage;
        items.push({
          threadId: thread.id,
          ...(stage === "findings" ? { writerState: "findings" as const } : {}),
          ...(review ? { reviewOf: writer } : {}),
          runStartedAt: hydrateOk ? (stored?.runStartedAt ?? null) : null,
          progress: hydrateOk && stored ? toProgress(stored) : { kind: "indeterminate" },
        });
      }

      lastSnapshotIdsByProject.set(projectId, new Set(items.map((item) => item.threadId)));

      try {
        for (const key of await kv.list(KV_PREFIX)) {
          const id = key.slice(KV_PREFIX.length);
          if (activeIds.has(id)) continue;
          const existing = await readStored(id);
          if (existing && (existing.projectId === projectId || existing.projectId === null)) {
            await serialize(id, async () => {
              if (activeIds.has(id)) return;
              const latest = await readStored(id);
              if (latest && (latest.projectId === projectId || latest.projectId === null)) {
                cache.delete(id);
                hydratedThisBoot.delete(id);
                await kv.delete(key);
              }
            });
          }
        }
      } catch (error) {
        bb.log.warn(`Running progress cleanup: ${String(error)}`);
      }

      return { items, idleParentIds: [...idleParentIds], observedAt };
    },
  });

  return { PROGRESS_EVENT_TYPES };
}
