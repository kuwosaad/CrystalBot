import { cancelled, codeHistory } from "./code-history";
import { shippedState } from "../workflows/landing-contract";
import { canAnswer, liveManualAsk } from "../decisions/live-asks";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  OPEN_WORK_DIGEST_AUTOMATION_NAME,
  OPEN_WORK_RPC_TAG,
  openWorkContract,
  openWorkInput,
  openWorkSnapshot,
  type OpenWorkCodeItem,
  type OpenWorkCodeStep,
  type OpenWorkInput,
  type OpenWorkNeedsYouItem,
  type OpenWorkScheduledItem,
  type OpenWorkSnapshot,
  type OpenWorkStoppedItem,
} from "./open-work-contract";
import { toInboxItems } from "../team/parent-board";
import type { ReviewPipeline } from "../workflows/review-pipeline";
import type { RoleRecord } from "../team/team";
import type { TeamStore } from "../team/team-store";
import type { VerificationRegistry } from "../workflows/verification";
import type { createManualDecisions } from "../decisions/manual-decisions";

const PAGE_SIZE = 200;
const MAX_SCANNED_THREADS = 1000;
const MAX_EVENT_CHECKS = 250;
const EVENT_CONCURRENCY = 12;
const DEFAULT_LIMIT = 20;
const MAX_ANCESTOR_DEPTH = 64;

type ListedThread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];
type ThreadLike = {
  id: string;
  projectId: string;
  parentThreadId: string | null;
  sourceThreadId?: string | null;
  visibility?: string;
  parentNotifications?: string;
  archivedAt?: number | null;
  deletedAt?: number | null;
};

export interface OpenWorkDeps {
  slips?: { list(): Parameters<typeof cancelled>[0] };
  team: TeamStore;
  chiefThreadId: () => Promise<string | null>;
  isTitanPrivate: (role: Pick<RoleRecord, "name" | "titanPrivate">) => Promise<boolean>;
  verification: VerificationRegistry;
  reviews: ReviewPipeline;
  manualDecisions: Pick<ReturnType<typeof createManualDecisions>, "list">;
  now?: () => number;
}

const automationItemSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().optional(),
  name: z.string().min(1),
  enabled: z.boolean(),
  nextRunAt: z.number().nullable().optional(),
  trigger: z.object({
    triggerType: z.string().optional(),
    runAt: z.number().nullable().optional(),
    cron: z.string().optional(),
  }).passthrough().optional(),
  execution: z.object({
    mode: z.string().optional(),
    targetThreadId: z.string().nullable().optional(),
  }).passthrough().optional(),
}).passthrough();

const automationListSchema = z.union([
  z.array(automationItemSchema),
  z.object({ automations: z.array(automationItemSchema) }).passthrough().transform((v) => v.automations),
  z.object({ items: z.array(automationItemSchema) }).passthrough().transform((v) => v.items),
]);

function safeTitle(raw: string | null | undefined, fallback = "Untitled chat"): string {
  const clean = (raw ?? "").replace(/[\r\n\t]+/g, " ").trim();
  if (!clean) return fallback;
  return clean.length > 100 ? `${clean.slice(0, 99).trimEnd()}…` : clean;
}

function safeOneLine(raw: string | null | undefined, max = 120): string {
  const clean = (raw ?? "").replace(/[\r\n\t]+/g, " ").trim();
  if (!clean) return "";
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

function stoppedLabel(kind: "interrupted" | "failed", reason: string | null): string {
  if (kind === "failed") {
    if (reason === "provisioning") return "Environment setup failed";
    return "Last turn failed";
  }
  switch (reason) {
    case "manual-stop":
      return "Stopped manually";
    case "server-restarted":
      return "Interrupted by server restart";
    case "host-daemon-restarted":
      return "Interrupted by host restart";
    case "host-removed":
      return "Interrupted because host disconnected";
    case "provider-turn-idle":
      return "Stopped mid-turn";
    default:
      return "Interrupted";
  }
}

export function codeStepLabel(step: OpenWorkCodeStep): string {
  switch (step) {
    case "awaiting-build":
      return "Waiting for build pin";
    case "awaiting-receipt":
      return "Waiting for local receipt";
    case "awaiting-review":
      return "Waiting for independent review";
    case "review-findings":
      return "Review found issues to fix";
    case "review-blocked":
      return "Review is blocked";
    case "awaiting-live-verification":
      // Never imply an install is missing merely because the recorded receipt is local.
      return "Review passed. No matching live build could be confirmed.";
    case "receipt-mismatch":
      return "Saved receipt does not match current files or target";
    case "status-unknown":
      return "Saved receipt or review status could not be verified";
  }
}

async function mapPool<T, R>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]!);
    }
  }
  const count = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: count }, () => run()));
  return results;
}

function emptySnapshot(
  generatedAt: number,
  scope: OpenWorkSnapshot["scope"],
  sources: OpenWorkSnapshot["sources"],
  warnings: string[],
): OpenWorkSnapshot {
  const partial = warnings.length > 0 || Object.values(sources).some((s) => s.status !== "ok");
  return openWorkSnapshot.parse({
    generatedAt,
    scope,
    counts: { total: 0, stopped: 0, code: 0, needsYou: 0, scheduled: 0, supersededCode: 0 },
    groups: { stopped: [], code: [], needsYou: [], scheduled: [] },
    truncated: { threads: false, events: false, stopped: false, code: false, needsYou: false, scheduled: false },
    nextRowOffset: null,
    nextEventsCursor: null,
    nextThreadOffset: null,
    sources,
    partial,
    warnings,
  });
}

function matchesFilter(
  fields: { bot: string | null; title: string; label: string; extra?: readonly (string | null | undefined)[] },
  roleFilter: string | null,
  queryFilter: string | null,
): boolean {
  if (roleFilter) {
    if (!fields.bot || fields.bot.toLocaleLowerCase() !== roleFilter.toLocaleLowerCase()) return false;
  }
  if (queryFilter) {
    const needle = queryFilter.toLocaleLowerCase();
    const haystack = [fields.title, fields.bot ?? "", fields.label, ...(fields.extra ?? [])]
      .filter((part): part is string => typeof part === "string" && part.length > 0)
      .join(" ")
      .toLocaleLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  return true;
}

export function createOpenWork(bb: BbPluginApi, deps: OpenWorkDeps) {
  const now = deps.now ?? Date.now;

  async function collect(rawInput: OpenWorkInput = {}, caller?: { threadId?: string | null }): Promise<OpenWorkSnapshot> {
    const input = openWorkInput.parse(rawInput);
    const limit = input.limit ?? DEFAULT_LIMIT;
    const rowOffset = input.rowOffset ?? 0;
    const eventsCursor = input.eventsCursor ?? 0;
    const threadOffset = input.threadOffset ?? 0;
    const generatedAt = now();
    const warnings: string[] = [];
    const sources: OpenWorkSnapshot["sources"] = {
      threads: { status: "ok" },
      events: { status: "ok" },
      codeJobs: { status: "ok" },
      needsYou: { status: "ok" },
      scheduledSends: { status: "ok" },
      automations: { status: "ok" },
    };

    const baseScope = (chiefId: string | null, projectId: string | null): OpenWorkSnapshot["scope"] => ({
      chiefThreadId: chiefId,
      projectId,
      role: input.role ?? null,
      query: input.query ?? null,
      group: input.group ?? null,
      limit,
    });

    // 1. Fail-closed role, placement, and privacy metadata resolution.
    let chiefId: string | null = null;
    let roles: RoleRecord[];
    let placementData: Awaited<ReturnType<TeamStore["placements"]>>;
    let managedReviewers: ReadonlySet<string>;
    try {
      chiefId = await deps.chiefThreadId();
      [roles, placementData, managedReviewers] = await Promise.all([
        deps.team.listRoles(),
        // checkAuthorization walks live parents itself. Keep this view read-only.
        deps.team.placements(chiefId, []),
        deps.reviews.managedReviewers(),
      ]);
    } catch {
      sources.threads = { status: "unavailable", note: "Could not verify roles or privacy settings; failing closed." };
      warnings.push("Could not verify roles or privacy settings; open work is hidden until lookups succeed.");
      return emptySnapshot(generatedAt, baseScope(chiefId, input.projectId ?? null), sources, warnings);
    }

    const roleByLower = new Map<string, RoleRecord>();
    const privateRoleNames = new Set<string>();
    try {
      for (const role of roles) {
        const key = role.name.toLocaleLowerCase();
        roleByLower.set(key, role);
        if (await deps.isTitanPrivate(role)) privateRoleNames.add(key);
      }
    } catch {
      sources.threads = { status: "unavailable", note: "Could not verify private role settings; failing closed." };
      warnings.push("Could not verify private role settings; open work is hidden.");
      return emptySnapshot(generatedAt, baseScope(chiefId, input.projectId ?? null), sources, warnings);
    }

    const optedOut = new Set(placementData.lineage.optedOut);
    const knownThreads = new Map<string, ThreadLike | null>();

    async function loadThread(id: string): Promise<ThreadLike | null> {
      if (knownThreads.has(id)) return knownThreads.get(id) ?? null;
      try {
        const fetched = await bb.sdk.threads.get({ threadId: id });
        knownThreads.set(id, fetched);
        return fetched;
      } catch {
        knownThreads.set(id, null);
        return null;
      }
    }

    // 2. Establish Chief project ownership FIRST (fail closed when no Chief resolves).
    if (!chiefId) {
      sources.threads = { status: "unavailable", note: "No Chief is configured; open work requires an active Chief." };
      warnings.push("No Chief is configured; open work is hidden until a Chief is set.");
      return emptySnapshot(generatedAt, baseScope(null, null), sources, warnings);
    }
    const chiefThread = await loadThread(chiefId);
    if (!chiefThread || chiefThread.archivedAt != null || chiefThread.deletedAt != null) {
      sources.threads = { status: "unavailable", note: "Could not verify Chief ownership; failing closed." };
      warnings.push("Could not verify Chief ownership; open work is hidden.");
      return emptySnapshot(generatedAt, baseScope(chiefId, null), sources, warnings);
    }
    const chiefProjectId = chiefThread.projectId;

    const projectId = input.projectId ?? chiefProjectId;
    if (projectId !== chiefProjectId) {
      sources.threads = { status: "unavailable", note: "Requested project does not match Chief ownership." };
      warnings.push("Open work cannot read a project outside the current Chief’s project.");
      return emptySnapshot(generatedAt, baseScope(chiefId, chiefProjectId), sources, warnings);
    }

    /**
     * Strict fail-closed ownership & privacy check across the thread and its full ancestor chain:
     * - Every node in the chain must be verifiable (missing/unreadable ancestor -> restricted).
     * - Every node must belong to `projectId`, not be hidden, opted-out, managed reviewer, or notification-off (non-Chief).
     * - Any stored team name or placement role must exist in `roleByLower` and NOT be private.
     * - Must positively establish team ownership (Chief, descendant of Chief, or valid non-private role);
     *   unrelated same-project roots with no team placement are excluded.
     */
    async function checkAuthorization(
      thread: ThreadLike,
      allowArchivedSelf = false,
    ): Promise<{ allowed: boolean; bot: string | null }> {
      if (thread.projectId !== projectId) return { allowed: false, bot: null };
      if (!allowArchivedSelf && thread.archivedAt != null) return { allowed: false, bot: null };
      if (thread.deletedAt != null) return { allowed: false, bot: null };
      if (thread.visibility === "hidden") return { allowed: false, bot: null };
      if (managedReviewers.has(thread.id) || optedOut.has(thread.id)) return { allowed: false, bot: null };

      let current: ThreadLike | null = thread;
      let currentId: string | null = thread.id;
      const seen = new Set<string>();
      let resolvedBot: string | null = thread.id === chiefId ? "Chief" : null;
      let ownerEstablished = thread.id === chiefId;

      while (currentId !== null) {
        if (seen.has(currentId) || seen.size >= MAX_ANCESTOR_DEPTH) return { allowed: false, bot: null };
        seen.add(currentId);

        if (managedReviewers.has(currentId) || optedOut.has(currentId)) return { allowed: false, bot: null };

        if (!current) {
          current = await loadThread(currentId);
          // Unverifiable / missing / deleted ancestor -> fail closed.
          if (!current || current.deletedAt != null) return { allowed: false, bot: null };
        }
        if (current.projectId !== projectId) return { allowed: false, bot: null };
        if (current.visibility === "hidden") return { allowed: false, bot: null };

        const rawName = placementData.names[currentId];
        const placement = placementData.map.get(currentId);

        const isChief = currentId === chiefId || placement?.kind === "chief";
        if (!isChief && current.parentNotifications === "off") return { allowed: false, bot: null };
        if (rawName && !(isChief && rawName.toLocaleLowerCase() === "chief")) {
          const role = roleByLower.get(rawName.trim().toLocaleLowerCase());
          if (!role || privateRoleNames.has(role.name.toLocaleLowerCase())) {
            return { allowed: false, bot: null };
          }
          if (resolvedBot === null) resolvedBot = role.displayName ?? role.name;
          ownerEstablished = true;
        }
        if (placement?.kind === "agent") {
          const role = roleByLower.get(placement.agent.toLocaleLowerCase());
          if (!role || privateRoleNames.has(role.name.toLocaleLowerCase())) {
            return { allowed: false, bot: null };
          }
          if (resolvedBot === null) resolvedBot = role.displayName ?? role.name;
          ownerEstablished = true;
        } else if (placement?.kind === "chief" || placement?.kind === "chief-helper") {
          if (placement.kind === "chief" && resolvedBot === null) resolvedBot = "Chief";
          ownerEstablished = true;
        }

        if (isChief) {
          ownerEstablished = true;
          break;
        }

        const nextId: string | null = current.parentThreadId ?? placementData.lineage.edges[currentId] ?? null;
        currentId = nextId;
        current = nextId ? (knownThreads.get(nextId) ?? null) : null;
      }

      if (!ownerEstablished) return { allowed: false, bot: null };
      return { allowed: true, bot: resolvedBot };
    }

    // 3. Verify calling thread permissions (for CLI callers inside a thread).
    if (caller?.threadId) {
      const callerThread = await loadThread(caller.threadId);
      if (!callerThread) {
        sources.threads = { status: "unavailable", note: "Could not verify calling thread permissions." };
        warnings.push("Could not verify calling thread permissions; failing closed.");
        return emptySnapshot(generatedAt, baseScope(chiefId, projectId), sources, warnings);
      }
      if (callerThread.projectId !== projectId) {
        sources.threads = { status: "unavailable", note: "Cross-project open work lookup is not allowed from this thread." };
        warnings.push("Cannot read open work from another project inside this thread.");
        return emptySnapshot(generatedAt, baseScope(chiefId, callerThread.projectId), sources, warnings);
      }
      const callerAuth = await checkAuthorization(callerThread);
      if (!callerAuth.allowed) {
        sources.threads = { status: "unavailable", note: "Private or restricted threads cannot read shared open work." };
        warnings.push("Open work is restricted from private, opted-out, or unowned threads.");
        return emptySnapshot(generatedAt, baseScope(chiefId, projectId), sources, warnings);
      }
    }

    // 4. Paginated read of unarchived visible threads in the authorized project (with outer threadOffset continuation).
    const rawThreads: ListedThread[] = [];
    let threadsTruncated = false;
    let nextThreadOffset: number | null = null;
    try {
      const endOffset = threadOffset + MAX_SCANNED_THREADS;
      for (let offset = threadOffset; offset < endOffset; offset += PAGE_SIZE) {
        const page = await bb.sdk.threads.list({
          projectId,
          archived: false,
          includeHidden: false,
          limit: PAGE_SIZE,
          offset,
        });
        rawThreads.push(...page);
        if (page.length < PAGE_SIZE) break;
        if (offset + PAGE_SIZE >= endOffset) {
          threadsTruncated = true;
          nextThreadOffset = endOffset;
        }
      }
    } catch {
      sources.threads = { status: "unavailable", note: "Could not list threads for this project." };
      warnings.push("Could not read project threads.");
      return emptySnapshot(generatedAt, baseScope(chiefId, projectId), sources, warnings);
    }

    if (threadsTruncated) {
      sources.threads = {
        status: "partial",
        note: `Scanned threads ${threadOffset + 1}–${nextThreadOffset}; pass --thread-offset ${nextThreadOffset} to check older threads.`,
      };
      warnings.push(`Showing results from threads ${threadOffset + 1}–${nextThreadOffset}; older threads remain.`);
    }

    for (const thread of rawThreads) knownThreads.set(thread.id, thread);

    const authorizedThreads = new Map<string, { thread: ListedThread; bot: string | null }>();
    for (const thread of rawThreads) {
      const auth = await checkAuthorization(thread);
      if (auth.allowed) {
        authorizedThreads.set(thread.id, { thread, bot: auth.bot });
      }
    }

    const wantStopped = !input.group || input.group === "stopped";
    const wantCode = !input.group || input.group === "code";
    const wantNeedsYou = !input.group || input.group === "needsYou";
    const wantScheduled = !input.group || input.group === "scheduled";
    const roleFilter = input.role ?? null;
    const queryFilter = input.query ?? null;

    // 5. Stopped / failed detection (SKIPPED completely when group !== stopped!).
    const stoppedByThread = new Map<string, OpenWorkStoppedItem>();
    let eventsTruncated = false;
    let nextEventsCursor: number | null = null;

    if (wantStopped) {
      const idleCandidates: { thread: ListedThread; bot: string | null }[] = [];

      for (const entry of authorizedThreads.values()) {
        const { thread, bot } = entry;
        const isRunning =
          thread.status === "active" ||
          thread.status === "starting" ||
          thread.status === "pending" ||
          thread.status === "stopping";
        if (isRunning) continue;

        if (thread.status === "error" || thread.runtime.displayStatus === "error" || thread.runtime.failure !== null) {
          const reason = thread.runtime.failure ?? "error";
          stoppedByThread.set(thread.id, {
            threadId: thread.id,
            title: safeTitle(thread.title),
            bot,
            kind: "failed",
            reason,
            label: stoppedLabel("failed", reason),
            updatedAt: thread.updatedAt,
            href: `/threads/${thread.id}`,
            codeStep: null,
            codeLabel: null,
            relatedThreadIds: [],
          });
          continue;
        }

        if (thread.status === "idle" && thread.id !== chiefId) {
          // Pre-filter by role before reading turn events to avoid unnecessary event queries.
          if (roleFilter && (!bot || bot.toLocaleLowerCase() !== roleFilter.toLocaleLowerCase())) continue;
          idleCandidates.push(entry);
        }
      }

      idleCandidates.sort((a, b) => b.thread.updatedAt - a.thread.updatedAt);
      const sliceEnd = eventsCursor + MAX_EVENT_CHECKS;
      eventsTruncated = sliceEnd < idleCandidates.length;
      nextEventsCursor = eventsTruncated ? sliceEnd : null;
      const toInspect = idleCandidates.slice(eventsCursor, sliceEnd);

      if (eventsTruncated) {
        sources.events = {
          status: "partial",
          note: `Checked idle threads ${eventsCursor + 1}–${sliceEnd} of ${idleCandidates.length}; pass --cursor ${sliceEnd} to check older chats.`,
        };
        warnings.push(`Checked ${toInspect.length} of ${idleCandidates.length} idle chats for interruptions; more older chats remain.`);
      }

      let eventReadFailures = 0;
      await mapPool(toInspect, EVENT_CONCURRENCY, async ({ thread, bot }) => {
        try {
          const events = await bb.sdk.threads.events.list({
            threadId: thread.id,
            order: "desc",
            limit: 4,
            types: ["turn/completed", "system/thread/interrupted"],
          });
          const latestTurn = events.find((e) => e.type === "turn/completed");
          if (!latestTurn) return;
          const turnData = (latestTurn.data ?? {}) as { status?: unknown };
          if (turnData.status === "interrupted") {
            const interruptedEvent = events.find(
              (e) => e.type === "system/thread/interrupted" && e.seq <= latestTurn.seq,
            );
            const reasonRaw = (interruptedEvent?.data as { reason?: unknown } | undefined)?.reason;
            const reason = typeof reasonRaw === "string" && reasonRaw.length > 0 ? reasonRaw : null;
            stoppedByThread.set(thread.id, {
              threadId: thread.id,
              title: safeTitle(thread.title),
              bot,
              kind: "interrupted",
              reason,
              label: stoppedLabel("interrupted", reason),
              updatedAt: thread.updatedAt,
              href: `/threads/${thread.id}`,
              codeStep: null,
              codeLabel: null,
              relatedThreadIds: [],
            });
          } else if (turnData.status === "failed") {
            stoppedByThread.set(thread.id, {
              threadId: thread.id,
              title: safeTitle(thread.title),
              bot,
              kind: "failed",
              reason: "turn-failed",
              label: stoppedLabel("failed", "turn-failed"),
              updatedAt: thread.updatedAt,
              href: `/threads/${thread.id}`,
              codeStep: null,
              codeLabel: null,
              relatedThreadIds: [],
            });
          }
        } catch {
          eventReadFailures += 1;
        }
      });

      if (eventReadFailures > 0) {
        const allFailed = eventReadFailures === toInspect.length && toInspect.length > 0;
        sources.events = {
          status: allFailed ? "unavailable" : "partial",
          note: `Could not read recent turn events for ${eventReadFailures} thread${eventReadFailures === 1 ? "" : "s"}.`,
        };
        warnings.push(`Could not check interruption status for ${eventReadFailures} thread${eventReadFailures === 1 ? "" : "s"}.`);
      }
    }

    // 6. Code awaiting next step (SKIPPED when filtering strictly to needsYou/scheduled).
    const codeItems: OpenWorkCodeItem[] = [];
    let supersededCodeCount = 0;

    if (wantCode || wantStopped) {
      try {
        const allJobs = await deps.verification.listJobs();
        const botOf = async (id: string) => {
          const placement = placementData.map.get(id);
          return placement?.kind === "agent" ? placement.agent : placement?.kind === "chief" ? "Chief" : null;
        };

        let closed = new Set<string>();
        try { closed = cancelled(deps.slips?.list() ?? []); }
        catch { warnings.push("Some cancelled jobs may still appear because task records were unavailable."); }
        const landed = codeHistory(bb);
        const candidateJobs = allJobs.filter((job) => {
          if (closed.has(job.threadId) || !authorizedThreads.has(job.threadId)) return false;
          // When only enriching stopped rows (group === "stopped"), only inspect jobs on stopped threads.
          if (!wantCode && !stoppedByThread.has(job.threadId)) return false;
          return true;
        });

        const candidateIds = candidateJobs.map((j) => j.threadId);
        let reviewLookupFailed = false;
        let verificationLookupFailures = 0;

        const [reviewStagesList, statusResults] = await Promise.all([
          candidateIds.length
            ? deps.reviews.stages(candidateIds).catch(() => {
              reviewLookupFailed = true;
              return null;
            })
            : Promise.resolve([]),
          mapPool(candidateJobs, EVENT_CONCURRENCY, async (job) => {
            try {
              const vStatus = await deps.verification.status(job.threadId, botOf);
              return { threadId: job.threadId, ok: true as const, vStatus };
            } catch {
              verificationLookupFailures += 1;
              return { threadId: job.threadId, ok: false as const, vStatus: "unverified" as const };
            }
          }),
        ]);

        if (reviewLookupFailed || verificationLookupFailures > 0) {
          sources.codeJobs = {
            status: "partial",
            note: "Some code review or verification checks could not be completed.",
          };
          warnings.push("Some code review or verification statuses could not be verified right now.");
        }

        const reviewStageMap = new Map((reviewStagesList ?? []).map((r) => [r.threadId, r.reviewStage]));
        const statusMap = new Map(statusResults.map((r) => [r.threadId, r]));

        interface ClassifiedCodeJob {
          job: (typeof candidateJobs)[number];
          thread: ListedThread;
          item: OpenWorkCodeItem;
          sortTime: number;
          targetKey: string;
        }

        const targetKeyOf = (target: { hostId: string; pluginId: string; installPath: string }) =>
          `${target.hostId}|${target.pluginId}|${target.installPath}`;

        const classified: ClassifiedCodeJob[] = [];
        for (const job of candidateJobs) {
          const auth = authorizedThreads.get(job.threadId)!;
          const statusEntry = statusMap.get(job.threadId);
          const vStatus = statusEntry?.vStatus ?? "unverified";
          const statusOk = statusEntry?.ok ?? false;
          const rStage = reviewStageMap.get(job.threadId) ?? null;
          const sortTime = Math.max(
            auth.thread.updatedAt,
            job.build?.pinnedAt ?? 0,
            job.evidence ? (Date.parse(job.evidence.checkedAt) || 0) : 0,
          );

          // Managed reviews can pass without a pinned verification build.
          if (job.review === "passed" && rStage === "passed") {
            const review = await deps.reviews.get(job.threadId);
            if (job.wasLive || await shippedState(bb.storage.kv, job.threadId, job.target, review)) continue;
            if (review?.stage === "passed" && review.localGate && review.packet &&
                await landed(job.target, review.packet, job.build?.revision)) continue;
          }
          // Live & cleared code job is complete.
          if (statusOk && vStatus === "live" && (rStage === "passed" || job.review === "passed")) {
            continue;
          }

          let step: OpenWorkCodeStep;
          if (!job.build && rStage && !["awaiting", "unknown"].includes(rStage)) {
            step = rStage === "passed" ? "awaiting-live-verification"
              : rStage === "findings" ? "review-findings" : rStage === "blocked" ? "review-blocked" : "awaiting-review";
          } else if (!job.build) {
            step = "awaiting-build";
          } else if (!job.evidence) {
            step = "awaiting-receipt";
          } else if (!statusOk || reviewLookupFailed) {
            // Preserve unknown status instead of falsely claiming a receipt mismatch.
            step = "status-unknown";
          } else if (rStage === "findings") {
            step = "review-findings";
          } else if (rStage === "blocked") {
            step = "review-blocked";
          } else if (rStage === "ready" || rStage === "dispatching" || rStage === "assigned" || job.review === "pending" || rStage === "awaiting") {
            // verification.status() returns "unverified" while review === "pending", and
            // currentReceipt() folds transient file/host read errors into null, so use status-unknown
            // rather than claiming a proven mismatch when currentReceipt() returns null.
            const receiptValid = await deps.verification.currentReceipt(job.threadId).then((r) => r !== null, () => null);
            step = receiptValid === true ? "awaiting-review" : "status-unknown";
          } else if (job.review === "passed" || rStage === "passed") {
            step = vStatus === "local" ? "awaiting-live-verification" : "status-unknown";
          } else {
            step = vStatus === "local" ? "awaiting-review" : "status-unknown";
          }

          const item: OpenWorkCodeItem = {
            threadId: job.threadId,
            title: safeTitle(auth.thread.title),
            bot: auth.bot,
            step,
            label: codeStepLabel(step),
            receiptKind: job.evidence?.kind ?? "none",
            verificationStatus: vStatus,
            reviewStage: rStage,
            targetPluginId: job.target.pluginId,
            targetBot: job.target.bot,
            updatedAt: auth.thread.updatedAt,
            href: `/threads/${job.threadId}`,
            supersededCount: 0,
            supersededThreadIds: [],
          };

          classified.push({ job, thread: auth.thread, item, sortTime, targetKey: targetKeyOf(job.target) });
        }

        // Only group/collapse jobs that have an AUTHORIZED, EXPLICIT replacement relationship:
        // an explicit fork/continuation (sourceThreadId === older.id) or identical pinned build revision+digest.
        // Never hide an unfinished parent job just because a child helper targets the same plugin!
        classified.sort((a, b) => b.sortTime - a.sortTime);
        const supersededBy = new Map<string, string>();
        for (let i = 0; i < classified.length; i++) {
          const newer = classified[i]!;
          for (let j = i + 1; j < classified.length; j++) {
            const older = classified[j]!;
            if (supersededBy.has(older.item.threadId)) continue;
            if (newer.targetKey !== older.targetKey) continue;
            const explicitReplacement = newer.thread.sourceThreadId === older.item.threadId;
            const sameBuild =
              Boolean(newer.job.build && older.job.build) &&
              newer.job.build!.revision === older.job.build!.revision &&
              newer.job.build!.installedDigest === older.job.build!.installedDigest;
            if (explicitReplacement || sameBuild) {
              supersededBy.set(older.item.threadId, newer.item.threadId);
              supersededCodeCount += 1;
            }
          }
        }

        const childrenByPrimary = new Map<string, string[]>();
        for (const [olderId, primaryId] of supersededBy.entries()) {
          // Follow chain to the newest non-superseded primary.
          let root = primaryId;
          const guard = new Set<string>([olderId]);
          while (supersededBy.has(root) && !guard.has(root)) {
            guard.add(root);
            root = supersededBy.get(root)!;
          }
          const list = childrenByPrimary.get(root) ?? [];
          list.push(olderId);
          childrenByPrimary.set(root, list);
        }

        for (const entry of classified) {
          if (supersededBy.has(entry.item.threadId)) continue;
          const collapsed = childrenByPrimary.get(entry.item.threadId) ?? [];
          const merged: OpenWorkCodeItem = {
            ...entry.item,
            supersededCount: collapsed.length,
            supersededThreadIds: collapsed.slice(0, 10),
          };

          const stoppedMatch = stoppedByThread.get(merged.threadId);
          if (stoppedMatch && input.group !== "code") {
            stoppedMatch.codeStep = merged.step;
            stoppedMatch.codeLabel = merged.label;
            if (merged.supersededThreadIds.length > 0) {
              stoppedMatch.relatedThreadIds = merged.supersededThreadIds;
            }
          } else if (wantCode) {
            codeItems.push(merged);
          }
        }
      } catch {
        sources.codeJobs = { status: "unavailable", note: "Could not read code verification or review records." };
        warnings.push("Could not check code verification or review status.");
      }
    }

    // 7. Pending Needs you (SKIPPED when group !== needsYou).
    const needsYouMap = new Map<string, OpenWorkNeedsYouItem>();
    if (wantNeedsYou) {
      try {
        const manual = deps.manualDecisions.list().decisions;
        const callerChat = caller?.threadId && placementData.chiefChats.get(caller.threadId);
        for (const item of manual) {
          if (callerChat && item.key.startsWith("slip-blocked:") && !callerChat.includes(item.threadId)) continue;
          const auth = authorizedThreads.get(item.threadId);
          if (!auth || !liveManualAsk(auth.thread.status, auth.thread.runtime.displayStatus, auth.thread.statusChangedAt, item)) continue;
          const existing = needsYouMap.get(item.threadId);
          const label = safeOneLine(item.question, 120) || "Decision waiting";
          if (existing) {
            existing.count += 1;
            existing.keys.push(item.key);
            existing.uncertain ||= item.state === "uncertain";
            existing.updatedAt = Math.max(existing.updatedAt, item.createdAt);
          } else {
            needsYouMap.set(item.threadId, {
              threadId: item.threadId,
              title: safeTitle(auth.thread.title),
              bot: auth.bot,
              source: "manual",
              count: 1,
              label,
              keys: [item.key],
              uncertain: item.state === "uncertain",
              updatedAt: Math.max(auth.thread.updatedAt, item.createdAt),
              href: `/threads/${item.threadId}`,
            });
          }
        }

        const nativeCandidates = [...authorizedThreads.values()].filter((entry) => entry.thread.hasPendingInteraction && canAnswer(entry.thread.status, entry.thread.runtime.displayStatus));
        let nativeFailures = 0;
        await mapPool(nativeCandidates, EVENT_CONCURRENCY, async ({ thread, bot }) => {
          try {
            const raw = await bb.sdk.threads.interactions.list({ threadId: thread.id });
            const inbox = toInboxItems(raw);
            if (inbox.length === 0) return;
            const label = safeOneLine(inbox[0]?.title, 120) || "Needs your input";
            const existing = needsYouMap.get(thread.id);
            if (existing) {
              existing.source = "both";
              existing.count += inbox.length;
              existing.updatedAt = Math.max(existing.updatedAt, thread.updatedAt);
            } else {
              needsYouMap.set(thread.id, {
                threadId: thread.id,
                title: safeTitle(thread.title),
                bot,
                source: "native",
                count: inbox.length,
                label,
                keys: [],
                uncertain: false,
                updatedAt: thread.updatedAt,
                href: `/threads/${thread.id}`,
              });
            }
          } catch {
            nativeFailures += 1;
          }
        });

        if (nativeFailures > 0) {
          const allFailed = nativeFailures === nativeCandidates.length && nativeCandidates.length > 0;
          sources.needsYou = {
            status: allFailed ? "unavailable" : "partial",
            note: `Could not read pending interactions for ${nativeFailures} thread${nativeFailures === 1 ? "" : "s"}.`,
          };
          warnings.push(`Could not read pending approvals/questions for ${nativeFailures} thread${nativeFailures === 1 ? "" : "s"}.`);
        }
      } catch {
        sources.needsYou = { status: "unavailable", note: "Could not read Needs you items." };
        warnings.push("Could not read Needs you items.");
      }
    }

    // 8. Scheduled work (SKIPPED when group !== scheduled).
    const scheduledItems: OpenWorkScheduledItem[] = [];
    if (wantScheduled) {
      const queuedCandidates = [...authorizedThreads.values()].filter((entry) => entry.thread.queuedWork !== "none");
      let scheduledSendFailures = 0;
      await mapPool(queuedCandidates, EVENT_CONCURRENCY, async ({ thread, bot }) => {
        try {
          const queued = await bb.sdk.threads.queuedMessages.list({ threadId: thread.id });
          const timed = queued.filter((msg) => msg.sendAt !== null || msg.waitingOn?.kind === "time");
          if (timed.length === 0) return;
          const nextRunAt = timed.reduce<number | null>((min, msg) => {
            if (typeof msg.sendAt !== "number") return min;
            return min === null ? msg.sendAt : Math.min(min, msg.sendAt);
          }, null);
          scheduledItems.push({
            id: `send:${thread.id}`,
            kind: "scheduled-send",
            threadId: thread.id,
            title: safeTitle(thread.title),
            bot,
            nextRunAt,
            count: timed.length,
            label: timed.length === 1 ? "Scheduled message" : `${timed.length} scheduled messages`,
            href: `/threads/${thread.id}`,
          });
        } catch {
          scheduledSendFailures += 1;
        }
      });
      if (scheduledSendFailures > 0) {
        const allFailed = scheduledSendFailures === queuedCandidates.length && queuedCandidates.length > 0;
        sources.scheduledSends = {
          status: allFailed ? "unavailable" : "partial",
          note: `Could not read scheduled messages for ${scheduledSendFailures} thread${scheduledSendFailures === 1 ? "" : "s"}.`,
        };
        warnings.push(`Could not read scheduled messages for ${scheduledSendFailures} thread${scheduledSendFailures === 1 ? "" : "s"}.`);
      }

      try {
        const discovered = await bb.sdk.plugins.experimental_discoverRpc({ pluginId: "automations" }).catch(() => []);
        const listMethod = discovered.find((m) => ["list", "listAutomations", "automations.list"].includes(m.method))?.method;
        if (!listMethod) {
          sources.automations = {
            status: "unavailable",
            note: "Scheduled automations are not exposed via cross-plugin RPC; run `bb automation list --project <id>` to inspect them.",
          };
          warnings.push("Scheduled automations could not be read directly here; use `bb automation list` to inspect them.");
        } else {
          const raw = await bb.sdk.plugins.callRpc({
            pluginId: "automations",
            method: listMethod,
            input: { projectId },
            outputSchema: automationListSchema,
          });
          for (const item of raw) {
            if (!item.enabled) continue;
            if (item.projectId && item.projectId !== projectId) continue;
            if (item.id === input.excludeAutomationId || item.name.trim() === OPEN_WORK_DIGEST_AUTOMATION_NAME) continue;

            const targetId = item.execution?.targetThreadId ?? null;
            let targetBot: string | null = null;
            if (targetId) {
              const auth = authorizedThreads.get(targetId);
              if (!auth) continue;
              targetBot = auth.bot;
            }

            const nextRunAt =
              typeof item.nextRunAt === "number"
                ? item.nextRunAt
                : typeof item.trigger?.runAt === "number"
                  ? item.trigger.runAt
                  : null;
            const isOnce = item.trigger?.triggerType === "once";
            scheduledItems.push({
              id: item.id,
              kind: "automation",
              threadId: targetId,
              title: safeTitle(item.name, "Scheduled automation"),
              bot: targetBot,
              nextRunAt,
              count: 1,
              label: isOnce ? "One-shot reminder" : "Recurring automation",
              href: targetId ? `/threads/${targetId}` : null,
            });
          }
        }
      } catch {
        sources.automations = {
          status: "unavailable",
          note: "Could not read scheduled automations.",
        };
        warnings.push("Could not read scheduled automations.");
      }
    }

    // 9. Sort, apply scoped filters, and enforce bounded output limits.
    const stoppedAll = wantStopped
      ? [...stoppedByThread.values()]
        .filter((item) => matchesFilter({ bot: item.bot, title: item.title, label: item.label, extra: [item.threadId, item.codeLabel] }, roleFilter, queryFilter))
        .sort((a, b) => b.updatedAt - a.updatedAt)
      : [];

    const codeAll = wantCode
      ? codeItems
        .filter((item) => matchesFilter({ bot: item.bot, title: item.title, label: item.label, extra: [item.threadId, item.targetPluginId, item.targetBot] }, roleFilter, queryFilter))
        .sort((a, b) => b.updatedAt - a.updatedAt)
      : [];

    const needsYouAll = wantNeedsYou
      ? [...needsYouMap.values()]
        .filter((item) => matchesFilter({ bot: item.bot, title: item.title, label: item.label, extra: [item.threadId, ...item.keys] }, roleFilter, queryFilter))
        .sort((a, b) => b.updatedAt - a.updatedAt)
      : [];

    const scheduledAll = wantScheduled
      ? scheduledItems
        .filter((item) => matchesFilter({ bot: item.bot, title: item.title, label: item.label, extra: [item.id, item.threadId] }, roleFilter, queryFilter))
        .sort((a, b) => (a.nextRunAt ?? Number.MAX_SAFE_INTEGER) - (b.nextRunAt ?? Number.MAX_SAFE_INTEGER))
      : [];

    const stopped = stoppedAll.slice(rowOffset, rowOffset + limit);
    const code = codeAll.slice(rowOffset, rowOffset + limit);
    const needsYou = needsYouAll.slice(rowOffset, rowOffset + limit);
    const scheduled = scheduledAll.slice(rowOffset, rowOffset + limit);

    const truncated = {
      threads: threadsTruncated,
      events: eventsTruncated,
      stopped: stoppedAll.length > rowOffset + limit,
      code: codeAll.length > rowOffset + limit,
      needsYou: needsYouAll.length > rowOffset + limit,
      scheduled: scheduledAll.length > rowOffset + limit,
    };
    const nextRowOffset =
      truncated.stopped || truncated.code || truncated.needsYou || truncated.scheduled
        ? rowOffset + limit
        : null;

    const total = stoppedAll.length + codeAll.length + needsYouAll.length + scheduledAll.length;
    const partial =
      warnings.length > 0 ||
      truncated.threads ||
      truncated.events ||
      Object.values(sources).some((s) => s.status !== "ok");

    return openWorkSnapshot.parse({
      generatedAt,
      scope: baseScope(chiefId, projectId),
      counts: {
        total,
        stopped: stoppedAll.length,
        code: codeAll.length,
        needsYou: needsYouAll.length,
        scheduled: scheduledAll.length,
        supersededCode: supersededCodeCount,
      },
      groups: { stopped, code, needsYou, scheduled },
      truncated,
      nextRowOffset,
      nextEventsCursor,
      nextThreadOffset,
      sources,
      partial,
      warnings,
    });
  }

  return { collect };
}

export type OpenWorkService = ReturnType<typeof createOpenWork>;

export function registerOpenWork(bb: BbPluginApi, deps: OpenWorkDeps): OpenWorkService {
  const service = createOpenWork(bb, deps);
  bb.rpc.register(openWorkContract, {
    async getOpenWork(input) {
      return service.collect(input);
    },
  });

  // Invalidate on-demand cache on relevant thread and queue lifecycle transitions (no polling, no timers).
  const invalidate = () => bb.rpc.experimental_invalidate([OPEN_WORK_RPC_TAG]);
  bb.events.on("thread.active", invalidate);
  bb.events.on("thread.idle", invalidate);
  bb.events.on("thread.failed", invalidate);
  bb.events.on("thread.archived", invalidate);
  bb.events.on("thread.unarchived", invalidate);
  bb.events.on("thread.deleted", invalidate);
  bb.events.on("interaction.pending", invalidate);
  bb.events.on("message.queued", invalidate);
  bb.events.on("message.dispatched", invalidate);
  bb.events.on("message.cancelled", invalidate);

  return service;
}

function formatWhen(ms: number | null): string {
  if (ms === null) return "time pending";
  try {
    return new Date(ms).toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }) + " IST";
  } catch {
    return new Date(ms).toISOString();
  }
}

/** Compact, bounded, plain-language formatter for `bb team open-work`. */
export function formatOpenWork(snapshot: OpenWorkSnapshot): string {
  const lines: string[] = [];
  const coreDegraded =
    snapshot.sources.threads.status !== "ok" ||
    snapshot.sources.events.status !== "ok" ||
    snapshot.sources.codeJobs.status !== "ok" ||
    snapshot.sources.needsYou.status !== "ok" ||
    snapshot.sources.scheduledSends.status !== "ok" ||
    snapshot.truncated.threads ||
    snapshot.truncated.events;

  if (snapshot.counts.total === 0) {
    lines.push(coreDegraded ? "Open work check was incomplete; some items may not be shown." : "No open work right now.");
  } else {
    const partialSuffix = snapshot.truncated.threads || snapshot.truncated.events ? "+" : "";
    lines.push(
      `Open work (${snapshot.counts.total}${partialSuffix}): ${snapshot.counts.stopped} stopped, ${snapshot.counts.code} code, ${snapshot.counts.needsYou} needs you, ${snapshot.counts.scheduled} scheduled.`,
    );
  }

  if (snapshot.groups.stopped.length > 0) {
    lines.push("", `Stopped or failed (${snapshot.counts.stopped}):`);
    for (const item of snapshot.groups.stopped) {
      const who = item.bot ? `[${item.bot}] ` : "";
      const codeSuffix = item.codeLabel ? ` · Code: ${item.codeLabel}` : "";
      lines.push(`- ${who}${item.title}: ${item.label}${codeSuffix} (@thread:${item.threadId})`);
    }
    if (snapshot.truncated.stopped) lines.push(`  …and ${snapshot.counts.stopped - snapshot.groups.stopped.length} more.`);
  }

  if (snapshot.groups.code.length > 0) {
    lines.push("", `Code awaiting next step (${snapshot.counts.code}):`);
    for (const item of snapshot.groups.code) {
      const who = item.bot ? `[${item.bot}] ` : "";
      const sup = item.supersededCount > 0 ? ` (+${item.supersededCount} older superseded)` : "";
      lines.push(`- ${who}${item.title}: ${item.label}${sup} (@thread:${item.threadId})`);
    }
    if (snapshot.truncated.code) lines.push(`  …and ${snapshot.counts.code - snapshot.groups.code.length} more.`);
  }

  if (snapshot.groups.needsYou.length > 0) {
    lines.push("", `Needs you (${snapshot.counts.needsYou}):`);
    for (const item of snapshot.groups.needsYou) {
      const who = item.bot ? `[${item.bot}] ` : "";
      const qty = item.count > 1 ? ` (${item.count} items)` : "";
      const uncertain = item.uncertain ? " [delivery unconfirmed]" : "";
      lines.push(`- ${who}${item.title}: ${item.label}${qty}${uncertain} (@thread:${item.threadId})`);
    }
    if (snapshot.truncated.needsYou) lines.push(`  …and ${snapshot.counts.needsYou - snapshot.groups.needsYou.length} more.`);
  }

  if (snapshot.groups.scheduled.length > 0) {
    lines.push("", `Scheduled (${snapshot.counts.scheduled}):`);
    for (const item of snapshot.groups.scheduled) {
      const who = item.bot ? `[${item.bot}] ` : "";
      const link = item.threadId ? ` (@thread:${item.threadId})` : "";
      lines.push(`- ${who}${item.title}: ${item.label}, ${formatWhen(item.nextRunAt)}${link}`);
    }
    if (snapshot.truncated.scheduled) lines.push(`  …and ${snapshot.counts.scheduled - snapshot.groups.scheduled.length} more.`);
  }

  if (snapshot.nextRowOffset !== null) {
    lines.push("", `More rows available with: bb team open-work --row-offset ${snapshot.nextRowOffset}`);
  }
  if (snapshot.nextEventsCursor !== null) {
    lines.push("", `More older idle chats can be checked with: bb team open-work --cursor ${snapshot.nextEventsCursor}`);
  }
  if (snapshot.nextThreadOffset !== null) {
    lines.push("", `Older threads can be scanned with: bb team open-work --thread-offset ${snapshot.nextThreadOffset}`);
  }

  if (snapshot.warnings.length > 0) {
    lines.push("", `Note: ${snapshot.warnings.join(" ")}`);
  }

  return lines.join("\n");
}
