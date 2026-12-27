import { BotHandoffs } from "./bot-handoffs-app";
import { useBotProfiles } from "../bots/bot-profile-app";
import { useHotzTrial } from "../interface/hotz-trial-app";
import { reviewBoardContract, reviewDisplay, type ReviewStage } from "../workflows/review-contract";
import {
  experimental_CollapsibleStackCard as CollapsibleStackCard,
  experimental_useRpcKeyedQuery as useRpcKeyedQuery,
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useComposer,
  useRealtimeConnectionState,
  useSdk,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { EASE, useMotionLevel } from "../appearance/motion";
import { alertLevels, MAX_BOARD_ROWS, parentBoardContract, verificationBoardContract, type AlertLevel, type ChildDetails, type InboxItem } from "./parent-board";
import { parentThreadContract } from "./parent-threads";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { helperNeedsYou, isFailed, isRunning, relativeTime } from "../chat/thread-groups";
import { teamContract } from "./team";
import { useLineage, useRoles } from "../interface/simple-mode-app";
import { resolveTeamPlacements } from "../interface/ui-shared";

const MAX_DETAILED = 60;
const FALLBACK_MS = 15_000;

export function childKey(thread: PluginSidebarThread | string): string {
  if (typeof thread === "string") return `${thread}~0~gone`;
  if (isRunning(thread)) return `${thread.id}~0~running`;
  return `${thread.id}~${isFailed(thread) ? 1 : 0}~${thread.status}:${thread.runtimeStatus}:${thread.updatedAt}:${thread.hasPendingInteraction ? 1 : 0}`;
}
const keyThread = (key: string) => key.slice(0, key.indexOf("~"));

const fallbackRefreshers = new Set<() => void>();
let fallbackTimer: ReturnType<typeof setInterval> | undefined;
function refreshFallback() {
  if (document.visibilityState !== "hidden") for (const refresh of fallbackRefreshers) refresh();
}
function watchFallback(refresh: () => void) {
  fallbackRefreshers.add(refresh);
  if (!fallbackTimer) {
    fallbackTimer = setInterval(refreshFallback, FALLBACK_MS);
    document.addEventListener("visibilitychange", refreshFallback);
  }
  return () => {
    fallbackRefreshers.delete(refresh);
    if (fallbackRefreshers.size || !fallbackTimer) return;
    clearInterval(fallbackTimer);
    fallbackTimer = undefined;
    document.removeEventListener("visibilitychange", refreshFallback);
  };
}

export function useChildDetails(keys: readonly string[], { enabled = true, live = [] }: { enabled?: boolean; live?: readonly string[] } = {}) {
  const signature = keys.join(" ");
  const stableKeys = useMemo(() => (signature ? signature.split(" ") : []), [signature]);
  const rows = useRpcKeyedQuery({ contract: parentBoardContract, method: "childRows", keys: stableKeys, enabled });
  const { refetch, refetchKeys } = rows;
  const liveSignature = stableKeys.filter((key) => live.includes(keyThread(key))).slice(0, MAX_DETAILED).join(" ");
  useEffect(() => {
    if (!enabled || !liveSignature) return;
    const liveKeys = liveSignature.split(" ");
    return watchFallback(() => void refetchKeys(liveKeys).catch(() => undefined));
  }, [enabled, liveSignature, refetchKeys]);
  const connection = useRealtimeConnectionState();
  const lastConnection = useRef(connection);
  useEffect(() => {
    const reconnected = lastConnection.current === "reconnecting" && connection === "connected";
    lastConnection.current = connection;
    if (reconnected && enabled && stableKeys.length) void refetch().catch(() => undefined);
  }, [connection, enabled, stableKeys.length, refetch]);
  const byId = useMemo(() => new Map(rows.error ? [] : stableKeys.flatMap((key) => {
    const row = rows.data?.[key];
    return row ? [[keyThread(key), row] as const] : [];
  })), [rows.data, rows.error, stableKeys]);
  const refetchRow = (id: string) => refetchKeys(stableKeys.filter(key => keyThread(key) === id));
  return { byId, isLoading: rows.isLoading, error: rows.error, refetch, refetchRow };
}

interface BatchConsumer {
  ids: readonly string[];
  notify: () => void;
}

const verifiedBatch = {
  ownerId: null as number | null,
  nextId: 1,
  mounted: new Set<number>(),
  consumers: new Map<number, BatchConsumer>(),
  idsVersion: 0,
  dataVersion: 0,
  jobsData: new Set<string>(),
  jobsCovered: new Set<string>(),
  jobsLoading: false,
  jobsError: null as unknown,
  reviewsData: [] as readonly { threadId: string; reviewStage: ReviewStage }[],
  reviewsCovered: new Set<string>(),
  reviewsLoading: false,
  reviewsError: null as unknown,
};

function resetVerifiedBatch() {
  verifiedBatch.ownerId = null;
  verifiedBatch.mounted.clear();
  verifiedBatch.jobsData = new Set();
  verifiedBatch.jobsCovered = new Set();
  verifiedBatch.jobsLoading = false;
  verifiedBatch.jobsError = null;
  verifiedBatch.reviewsData = [];
  verifiedBatch.reviewsCovered = new Set();
  verifiedBatch.reviewsLoading = false;
  verifiedBatch.reviewsError = null;
  verifiedBatch.idsVersion++;
  verifiedBatch.dataVersion++;
}

function notifyVerifiedOwner() {
  verifiedBatch.idsVersion++;
  if (verifiedBatch.ownerId !== null) {
    verifiedBatch.consumers.get(verifiedBatch.ownerId)?.notify();
  }
}

function promoteVerifiedOwner() {
  for (const [subId, consumer] of verifiedBatch.consumers) {
    if (verifiedBatch.mounted.has(subId)) {
      verifiedBatch.ownerId = subId;
      verifiedBatch.idsVersion++;
      consumer.notify();
      return;
    }
  }
  const firstSub = verifiedBatch.consumers.entries().next().value as [number, BatchConsumer] | undefined;
  if (firstSub) {
    verifiedBatch.ownerId = firstSub[0];
    verifiedBatch.idsVersion++;
    firstSub[1].notify();
    return;
  }
  const firstMounted = verifiedBatch.mounted.values().next().value as number | undefined;
  if (firstMounted !== undefined) {
    verifiedBatch.ownerId = firstMounted;
    verifiedBatch.idsVersion++;
    return;
  }
  resetVerifiedBatch();
}

function useBatchedVerifiedQueries(allIds: readonly string[]) {
  const idRef = useRef<number | null>(null);
  if (idRef.current === null) idRef.current = verifiedBatch.nextId++;
  const consumerId = idRef.current;
  const signature = allIds.join("\0");

  const subscribe = useCallback((onStoreChange: () => void) => {
    verifiedBatch.consumers.set(consumerId, { ids: allIds, notify: onStoreChange });
    if (verifiedBatch.ownerId === null || (!verifiedBatch.mounted.has(verifiedBatch.ownerId) && !verifiedBatch.consumers.has(verifiedBatch.ownerId))) {
      verifiedBatch.ownerId = consumerId;
      verifiedBatch.idsVersion++;
      onStoreChange();
    } else if (verifiedBatch.ownerId !== consumerId) {
      notifyVerifiedOwner();
    }
    return () => {
      verifiedBatch.consumers.delete(consumerId);
      if (verifiedBatch.consumers.size === 0 && verifiedBatch.mounted.size === 0) {
        resetVerifiedBatch();
        return;
      }
      if (verifiedBatch.ownerId === consumerId) {
        promoteVerifiedOwner();
      } else {
        notifyVerifiedOwner();
      }
    };
  }, [consumerId]);

  const getSnapshot = useCallback(
    () => (verifiedBatch.ownerId === consumerId ? `o:${verifiedBatch.idsVersion}` : `s:${verifiedBatch.dataVersion}`),
    [consumerId],
  );
  useSyncExternalStore(subscribe, getSnapshot, () => "o:0");

  useLayoutEffect(() => {
    verifiedBatch.mounted.add(consumerId);
    const existing = verifiedBatch.consumers.get(consumerId);
    if (existing) existing.ids = allIds;
    else verifiedBatch.consumers.set(consumerId, { ids: allIds, notify: () => undefined });
    if (verifiedBatch.ownerId === null || !verifiedBatch.mounted.has(verifiedBatch.ownerId)) {
      verifiedBatch.ownerId = consumerId;
      verifiedBatch.idsVersion++;
    } else if (verifiedBatch.ownerId !== consumerId) {
      notifyVerifiedOwner();
    }
    return () => {
      verifiedBatch.mounted.delete(consumerId);
      verifiedBatch.consumers.delete(consumerId);
      if (verifiedBatch.mounted.size === 0 && verifiedBatch.consumers.size === 0) {
        resetVerifiedBatch();
      } else if (verifiedBatch.ownerId === consumerId) {
        promoteVerifiedOwner();
      } else {
        notifyVerifiedOwner();
      }
    };
  }, [consumerId]);

  useLayoutEffect(() => {
    const existing = verifiedBatch.consumers.get(consumerId);
    if (!existing) return;
    const prevSig = existing.ids.join("\0");
    if (prevSig !== signature) {
      existing.ids = allIds;
      notifyVerifiedOwner();
    }
  }, [consumerId, signature, allIds]);

  const isOwner = verifiedBatch.ownerId === consumerId;
  const currentIdsVersion = verifiedBatch.idsVersion;
  const batchedIds = useMemo(() => {
    if (!isOwner) return [] as string[];
    const union = new Set<string>(allIds);
    for (const consumer of verifiedBatch.consumers.values()) {
      for (const id of consumer.ids) union.add(id);
    }
    return [...union].sort().slice(0, 10000);
  }, [isOwner, signature, currentIdsVersion]);

  const jobsQuery = useRpcQuery({
    contract: verificationBoardContract,
    method: "codeJobs",
    input: { threadIds: batchedIds },
    enabled: isOwner && batchedIds.length > 0,
  });
  const reviewsQuery = useRpcQuery({
    contract: reviewBoardContract,
    method: "reviewStages",
    input: { threadIds: batchedIds },
    enabled: isOwner && batchedIds.length > 0,
  });

  useLayoutEffect(() => {
    if (verifiedBatch.ownerId !== consumerId) return;
    const nextJobsData = jobsQuery.data ? new Set(jobsQuery.data) : verifiedBatch.jobsData;
    const nextJobsCovered = jobsQuery.data !== undefined && !jobsQuery.isLoading ? new Set(batchedIds) : new Set<string>();
    const nextReviewsData = reviewsQuery.data ?? verifiedBatch.reviewsData;
    const nextReviewsCovered = reviewsQuery.data !== undefined && !reviewsQuery.isLoading ? new Set(batchedIds) : new Set<string>();
    const jobsSig = [...nextJobsData].sort().join("\0");
    const prevJobsSig = [...verifiedBatch.jobsData].sort().join("\0");
    const jobsCovSig = [...nextJobsCovered].sort().join("\0");
    const prevJobsCovSig = [...verifiedBatch.jobsCovered].sort().join("\0");
    const revCovSig = [...nextReviewsCovered].sort().join("\0");
    const prevRevCovSig = [...verifiedBatch.reviewsCovered].sort().join("\0");
    const changed =
      jobsSig !== prevJobsSig ||
      jobsCovSig !== prevJobsCovSig ||
      verifiedBatch.jobsLoading !== jobsQuery.isLoading ||
      verifiedBatch.jobsError !== jobsQuery.error ||
      verifiedBatch.reviewsData !== nextReviewsData ||
      revCovSig !== prevRevCovSig ||
      verifiedBatch.reviewsLoading !== reviewsQuery.isLoading ||
      verifiedBatch.reviewsError !== reviewsQuery.error;
    verifiedBatch.jobsData = nextJobsData;
    verifiedBatch.jobsCovered = nextJobsCovered;
    verifiedBatch.jobsLoading = jobsQuery.isLoading;
    verifiedBatch.jobsError = jobsQuery.error;
    verifiedBatch.reviewsData = nextReviewsData;
    verifiedBatch.reviewsCovered = nextReviewsCovered;
    verifiedBatch.reviewsLoading = reviewsQuery.isLoading;
    verifiedBatch.reviewsError = reviewsQuery.error;
    if (changed) {
      verifiedBatch.dataVersion++;
      for (const [subId, consumer] of verifiedBatch.consumers) {
        if (subId !== consumerId) consumer.notify();
      }
    }
  }, [isOwner, consumerId, batchedIds, jobsQuery.data, jobsQuery.isLoading, jobsQuery.error, reviewsQuery.data, reviewsQuery.isLoading, reviewsQuery.error]);

  const idSet = useMemo(() => new Set(allIds), [signature]);

  if (isOwner) {
    const jobsData = jobsQuery.data?.filter((id) => idSet.has(id));
    const reviewsData = reviewsQuery.data?.filter((item) => idSet.has(item.threadId));
    return {
      jobs: { data: jobsData, isLoading: allIds.length > 0 && jobsQuery.isLoading, error: jobsQuery.error },
      reviews: { data: reviewsData, isLoading: allIds.length > 0 && reviewsQuery.isLoading, error: reviewsQuery.error },
    };
  }

  const jobsCovered = allIds.every((id) => verifiedBatch.jobsCovered.has(id));
  const reviewsCovered = allIds.every((id) => verifiedBatch.reviewsCovered.has(id));
  return {
    jobs: {
      data: jobsCovered ? allIds.filter((id) => verifiedBatch.jobsData.has(id)) : undefined,
      isLoading: allIds.length > 0 && !verifiedBatch.jobsError && (!jobsCovered || verifiedBatch.jobsLoading),
      error: verifiedBatch.jobsError,
    },
    reviews: {
      data: reviewsCovered ? verifiedBatch.reviewsData.filter((item) => idSet.has(item.threadId)) : undefined,
      isLoading: allIds.length > 0 && !verifiedBatch.reviewsError && (!reviewsCovered || verifiedBatch.reviewsLoading),
      error: verifiedBatch.reviewsError,
    },
  };
}

/** Shared fail-closed code-job + review-stage merge used by ParentBoard and ResultCard. */
export function useVerifiedDetails(
  items: readonly (PluginSidebarThread | string)[],
  { liveFilter }: { liveFilter?: (id: string) => boolean } = {},
) {
  const allIds = useMemo(() => items.map((item) => (typeof item === "string" ? item : item.id)).slice(0, 10000), [items]);
  const { jobs, reviews } = useBatchedVerifiedQueries(allIds);
  const codeIds = useMemo(() => new Set(jobs.data ?? []), [jobs.data]);
  const keys = useMemo(() => {
    const picked = new Set([
      ...items.slice(0, MAX_DETAILED),
      ...items.filter((item) => codeIds.has(typeof item === "string" ? item : item.id)).slice(0, MAX_DETAILED),
    ]);
    // Preserve sidebar titles beyond the full-detail limit without reading more replies.
    const keys = [...picked].map(childKey);
    for (const item of items) {
      if (keys.length >= MAX_BOARD_ROWS) break;
      if (!picked.has(item)) keys.push(`${typeof item === "string" ? item : item.id}~0~preview`);
    }
    return keys;
  }, [items, codeIds]);
  const live = useMemo(
    () => (jobs.data ?? []).filter((id) => !liveFilter || liveFilter(id)),
    [jobs.data, liveFilter],
  );
  const query = useChildDetails(keys, { live });
  const reviewCache = useRef(new Map<string, ReviewStage>());
  if (!reviews.error && !reviews.isLoading && reviews.data) {
    for (const id of allIds) reviewCache.current.delete(id);
    for (const item of reviews.data) reviewCache.current.set(item.threadId, item.reviewStage);
  }
  const knownJobs = useMemo(() => new Set([
    ...(jobs.data ?? []),
    ...[...query.byId.values()].filter((item) => item.verification && item.verification !== "plain").map((item) => item.threadId),
  ]), [jobs.data, query.byId]);
  const byId = useMemo(() => {
    const entries = new Map(query.byId);
    const trusted = !jobs.error && !jobs.isLoading;
    const base = (id: string, old?: ChildDetails): ChildDetails => ({
      threadId: id,
      summary: old?.summary ?? null,
      inbox: old?.inbox ?? [],
      retry: old?.retry ?? null,
      ...old,
    });
    for (const id of knownJobs) {
      const old = entries.get(id);
      const verification = trusted && old?.verification && old.verification !== "plain" ? old.verification : "unverified";
      entries.set(id, { ...base(id, old), verification });
    }
    const reviewStages = new Map(reviewCache.current);
    for (const item of query.byId.values()) {
      if (item.reviewStage && !reviewStages.has(item.threadId)) reviewStages.set(item.threadId, item.reviewStage);
    }
    for (const [id, stage] of reviewStages) {
      entries.set(id, { ...base(id, entries.get(id)), reviewStage: reviews.error ? "unknown" : stage });
    }
    return entries;
  }, [query.byId, jobs.error, jobs.isLoading, knownJobs, reviews.data, reviews.error, reviews.isLoading]);

  // A verification or review entry alone does not authorize a preview.
  function canPreview(id: string) {
    const row = query.byId.get(id);
    return !!row && !row.privateHandoff && !row.privacyUnavailable && !row.unknownRole;
  }
  const checking = (id: string) => query.isLoading && !query.byId.has(id);
  return { byId, knownJobs, isLoading: query.isLoading, error: query.error, refetch: query.refetch, refetchRow: query.refetchRow, canPreview, checking };
}

const alertLabels: Record<AlertLevel, string> = {
  "input-only": "Only when you're needed",
  all: "Everything, finished work too",
  muted: "Off",
};

type GroupKey = "needsYou" | "running" | "stopped" | "review" | "reviewChanges" | "reviewBlocked" | "unverified" | "doneToday" | "earlier";
const GROUP_ORDER: readonly GroupKey[] = ["needsYou", "running", "stopped", "review", "reviewChanges", "reviewBlocked", "unverified", "doneToday", "earlier"];
const groupTitles: Record<GroupKey, string> = {
  needsYou: "Needs you",
  running: "Running",
  stopped: "Stopped",
  review: "Awaiting review",
  reviewChanges: "Review needs changes",
  reviewBlocked: "Review blocked",
  unverified: "Awaiting verification",
  doneToday: "Done today",
  earlier: "Earlier",
};

const isUnverifiedCode = (details: ChildDetails | undefined, knownCode: boolean) =>
  details?.verification === "unverified" || (knownCode && (!details?.verification || details.verification === "plain"));

export function descendantsOf(parentId: string, threads: readonly PluginSidebarThread[]): PluginSidebarThread[] {
  const byParent = new Map<string, PluginSidebarThread[]>();
  for (const thread of threads) {
    if (thread.isArchived || thread.parentThreadId === null) continue;
    const list = byParent.get(thread.parentThreadId) ?? [];
    list.push(thread);
    byParent.set(thread.parentThreadId, list);
  }
  const result: PluginSidebarThread[] = [];
  const seen = new Set([parentId]);
  const queue = [parentId];
  while (queue.length) {
    for (const child of byParent.get(queue.shift()!) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      result.push(child);
      queue.push(child.id);
    }
  }
  return result;
}

export function conversationDescendants(threadId: string, threads: readonly PluginSidebarThread[], continuations: Readonly<Record<string, string>>): PluginSidebarThread[] {
  const latest = continuations[threadId] ?? threadId;
  const parts = [latest, ...Object.keys(continuations).filter((id) => continuations[id] === latest)];
  return [...new Map(parts.flatMap((id) => descendantsOf(id, threads)).filter((thread) => !parts.includes(thread.id)).map((thread) => [thread.id, thread])).values()];
}

export function groupFor(thread: PluginSidebarThread, details: ChildDetails | undefined, now: number, knownCode = false): GroupKey {
  if (helperNeedsYou(thread) || (details?.inbox.length ?? 0) > 0 || details?.retry?.kind === "decline") return "needsYou";
  if (isRunning(thread)) return "running";
  if (isFailed(thread) || thread.runtimeStatus === "waiting-for-host") return "stopped";
  const review = reviewDisplay(details?.reviewStage);
  if (review) return review.group;
  if (details?.verification === "local" || isUnverifiedCode(details, knownCode)) return "unverified";
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  return thread.updatedAt >= midnight.getTime() ? "doneToday" : "earlier";
}

export function lineFor(thread: PluginSidebarThread, details: ChildDetails | undefined, knownCode = false, loading = false): string {
  if (details?.retry?.kind === "retry") {
    const time = new Date(details.retry.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return `Hit a usage limit. Resumes by itself at ${time}.`;
  }
  if (details?.retry?.kind === "decline") return `Stopped on a limit and won't restart by itself: ${details.retry.reason}`;
  if (thread.queuedWork === "failed") return "A queued message couldn't be sent.";
  if (thread.runtimeStatus === "waiting-for-host") return "Waiting for its machine to come back online.";
  if (isFailed(thread)) return details?.summary ? `Failed. ${details.summary}` : "Stopped with an error.";
  if (isRunning(thread)) return "Working on it…";
  const review = reviewDisplay(details?.reviewStage);
  if (review) return review.line;
  if (isUnverifiedCode(details, knownCode)) return "Verification not available.";
  if (details?.verification === "local") return "Built locally. Live verification is still needed.";
  if (details?.verification === "live") return "Verified live against the recorded target and evidence.";
  return details ? details.summary ?? "No summary available." : loading ? "Loading status…" : "Status unavailable.";
}

export function missionPhase(thread: PluginSidebarThread, details: ChildDetails | undefined, knownCode: boolean): string | null {
  if (details?.retry?.kind === "retry") return "Waiting for retry";
  if (thread.hasPendingInteraction || (details?.inbox.length ?? 0) > 0) return "Needs you";
  if (thread.runtimeStatus === "waiting-for-host") return "Waiting for host";
  if (isFailed(thread)) return "Failed";
  const stage = details?.reviewStage;
  if (stage === "ready" || stage === "dispatching" || stage === "assigned") return "Reviewing";
  if (stage === "findings") return isRunning(thread) ? "Fixing review feedback" : "Review needs fixes";
  if (stage === "blocked" || stage === "unknown") return "Review needs attention";
  if (stage === "awaiting" && !isRunning(thread)) return "Awaiting review packet";
  if (isRunning(thread)) return "Working";
  if (details?.verification === "local") return "Ready to install";
  return isUnverifiedCode(details, knownCode) ? "Awaiting verification" : null;
}

export function MissionStrip({ children, details, knownJobs, names, optedOut, now }: {
  children: readonly PluginSidebarThread[];
  details: ReadonlyMap<string, ChildDetails>;
  knownJobs: ReadonlySet<string>;
  names: Readonly<Record<string, string>>;
  optedOut: ReadonlySet<string>;
  now: number;
}) {
  const navigate = useBbNavigate();
  const { displayName } = useBotProfiles();
  const byId = new Map(children.map((child) => [child.id, child]));
  const missions = children.flatMap((child) => {
    let current: PluginSidebarThread | undefined = child;
    let bot: string | undefined;
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (current.parentNotifications === "off" || optedOut.has(current.id)) return [];
      bot ??= names[current.id];
      current = current.parentThreadId ? byId.get(current.parentThreadId) : undefined;
    }
    const phase = missionPhase(child, details.get(child.id), knownJobs.has(child.id));
    return phase ? [{ child, bot: bot ?? "Helper", phase }] : [];
  });
  const [displayNow, setDisplayNow] = useState(now);
  const visible = missions.length > 0;
  useEffect(() => {
    if (!visible) return;
    const started = Date.now();
    setDisplayNow(now);
    const timer = setInterval(() => setDisplayNow(now + Date.now() - started), 30_000);
    return () => clearInterval(timer);
  }, [visible, now]);
  if (!missions.length) return null;
  return (
    <div aria-label="Active missions" className="flex max-h-32 flex-wrap gap-1 overflow-y-auto px-1 pb-1">
      {missions.map(({ child, bot, phase }) => (
        <button
          key={child.id}
          type="button"
          onClick={() => navigate.toThread(child.id)}
          className="min-w-0 max-w-full rounded-md border border-border px-2 py-1 text-left text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
          title={child.displayTitle}
        >
          <span className="font-medium">{displayName(bot)}</span>{" · "}
          <span>{child.displayTitle || "Untitled mission"}</span>{" · "}
          <span className="text-muted-foreground">{phase} · {relativeTime(child.createdAt, displayNow)} old</span>
        </button>
      ))}
    </div>
  );
}

const buttonClass = "rounded-md border border-border px-2 py-1 text-xs font-medium outline-none transition-[background-color,transform] duration-100 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60";

export function InboxEntry({ child, item, onDone }: { child: PluginSidebarThread; item: InboxItem; onDone: () => void }) {
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const motion = useMotionLevel();
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const btn = motion === "full" ? `${buttonClass} active:scale-[0.97]` : buttonClass;
  useLayoutEffect(() => {
    if (motion === "off") return;
    ref.current?.animate?.(motion === "full"
      ? [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }]
      : [{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: EASE });
  }, [motion]);

  async function send(resolution: Parameters<typeof sdk.threads.interactions.resolve>[0]["resolution"]) {
    setState("sending");
    try {
      await sdk.threads.interactions.resolve({ threadId: child.id, interactionId: item.id, resolution });
      setState("sent");
      onDone();
    } catch {
      setState("error");
    }
  }

  if (state === "sent") return <p className="text-xs text-muted-foreground" role="status">Sent to {child.displayTitle}.</p>;
  return (
    <div ref={ref} className="mt-1 space-y-1" data-inbox-item={item.id}>
      <p className="text-xs">{item.title}</p>
      {item.detail && (
        <p className={`truncate text-xs text-muted-foreground ${item.kind === "approval" && item.title.includes("command") ? "font-mono" : ""}`} title={item.detail}>
          {item.detail}
        </p>
      )}
      <div className="flex flex-wrap gap-1">
        {item.canApprove && (
          <button type="button" className={btn} disabled={state === "sending"} onClick={() => void send({ decision: "allow_once", grantedPermissions: null })}>Approve</button>
        )}
        {item.canDeny && (
          <button type="button" className={btn} disabled={state === "sending"} onClick={() => void send({ decision: "deny" })}>Deny</button>
        )}
        {item.questionId !== null && item.options.map((option) => (
          <button
            key={option.value}
            type="button"
            className={btn}
            disabled={state === "sending"}
            onClick={() => void send({ kind: "user_answer", answers: { [item.questionId!]: { selected: [option.value] } } })}
          >
            {option.label}
          </button>
        ))}
        <button type="button" className={`${btn} text-muted-foreground`} onClick={() => navigate.toThread(child.id)}>
          {item.canApprove || item.questionId !== null ? "Open" : "Open to answer"}
        </button>
      </div>
      {state === "error" && <p className="text-xs text-destructive" role="alert">That didn’t go through. Open the thread to answer there.</p>}
    </div>
  );
}

function AlertsControl({ threadId }: { threadId: string }) {
  const query = useRpcQuery({ contract: parentBoardContract, method: "getAlertLevel", input: { threadId } });
  const mutation = useRpcMutation({
    contract: parentBoardContract,
    method: "setAlertLevel",
    optimistic({ level }, cache) {
      cache.update("getAlertLevel", { threadId }, () => ({ level }));
    },
  });
  if (!query.data) return null;
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <span>Phone alerts</span>
      <select
        aria-label="Phone alerts for this parent thread"
        value={query.data.level}
        disabled={mutation.isPending}
        onChange={(event) => void mutation.mutate({ threadId, level: event.target.value as AlertLevel }).catch(() => undefined)}
        className="min-w-0 rounded-md border border-border bg-transparent px-1 py-0.5 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {alertLevels.map((level) => <option key={level} value={level}>{alertLabels[level]}</option>)}
      </select>
    </label>
  );
}

export function PrivacyUnavailable({ threadId, retry }: { threadId?: string; retry: () => Promise<unknown> }) {
  const navigate = useBbNavigate();
  const [busy, setBusy] = useState(false);
  async function checkAgain() {
    setBusy(true);
    try { await retry(); }
    catch { /* Keep the privacy warning and the retry action available. */ }
    finally { setBusy(false); }
  }
  return <div className="flex flex-wrap items-center gap-1 text-sm" data-privacy-unavailable="">
    <span role="status" className="text-muted-foreground">Couldn’t check privacy.</span>
    <button type="button" className="min-h-11 px-2 font-medium hover:underline" disabled={busy} onClick={() => void checkAgain()}>
      {busy ? "Checking…" : "Retry"}
    </button>
    {threadId && <button type="button" className="min-h-11 px-2 font-medium hover:underline" onClick={() => navigate.toThread(threadId)}>Open chat</button>}
  </div>;
}

export interface ActivityHelpers {
  rows: { child: PluginSidebarThread; bot: string | null; group: GroupKey; details?: ChildDetails; actions: ReactNode }[];
  withheld: Set<string>;
  notice: ReactNode;
  links: ReactNode;
  alerts: ReactNode;
  refresh: () => Promise<unknown>;
}

type BoardProps = {
  threadId: string;
  variant?: "card" | "urgent" | "page" | "workline";
  renderPage?: (helpers: ActivityHelpers) => ReactNode;
};

export function ParentBoard({ threadId, variant = "card", renderPage }: BoardProps) {
  return variant === "urgent" ? <UrgentBoard threadId={threadId} /> : <Board threadId={threadId} variant={variant} renderPage={renderPage} />;
}

function UrgentBoard({ threadId }: { threadId: string }) {
  const { threads } = useSidebarThreads();
  const children = useMemo(() => descendantsOf(threadId, threads), [threadId, threads]);
  const candidates = children.filter((child) => child.hasPendingInteraction || isFailed(child)).slice(0, MAX_DETAILED);
  const details = useChildDetails(candidates.map(childKey));
  const now = Date.now();
  return children.some((child) => groupFor(child, details.byId.get(child.id), now) === "needsYou")
    ? <Board threadId={threadId} variant="urgent" />
    : null;
}

function Board({ threadId, variant, renderPage }: BoardProps) {
  const inline = variant === "page" || variant === "workline";
  const navigate = useBbNavigate();
  const { threads } = useSidebarThreads();
  const [showEarlier, setShowEarlier] = useState(false);
  const [collapseKey, setCollapseKey] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (inline) return;
    const expanded = () => (contentRef.current?.getClientRects().length ?? 0) > 0;
    const collapse = () => setCollapseKey((value) => value + 1);
    const onPointerDown = (event: PointerEvent) => {
      if (expanded() && event.target instanceof Node && !rootRef.current?.contains(event.target)) collapse();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !expanded()) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const inBoard = target !== null && rootRef.current?.contains(target);
      const typing = target !== null && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      if (inBoard || !typing) {
        if (inBoard) event.stopPropagation();
        collapse();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [inline]);

  const now = Date.now();
  const rawChildren = useMemo(() => descendantsOf(threadId, threads), [threadId, threads]);
  const names = useSharedNullRpcQuery(teamContract, "listTeamNames");
  const lineage = useSharedNullRpcQuery(teamContract, "listLineage");
  const roles = useSharedNullRpcQuery(teamContract, "listRoles");
  const permissionsPending = variant === "page" && (names.data === undefined || lineage.data === undefined || roles.data === undefined) && !names.error && !lineage.error && !roles.error;
  const permissionsFailed = variant === "page" && Boolean(names.error || lineage.error || roles.error);
  const permissionsReady = variant !== "page" || (!permissionsPending && !permissionsFailed);
  const children = useMemo(() => {
    if (variant !== "page") return rawChildren;
    // Fail closed on Activity: withhold ALL helper rows and detail requests until
    // team names, lineage, and roles all positively succeed (no title flash, no stale cache leak).
    if (!permissionsReady || !names.data || !lineage.data || !roles.data) return [];
    const roleMap = new Map(roles.data.filter(role => !role.profileOnly).map((r) => [r.name.toLocaleLowerCase(), r]));
    const teamNames = names.data;
    const edges = lineage.data.edges;
    const optedOut = new Set(lineage.data.optedOut);
    const parentOf = new Map(threads.map((t) => [t.id, t.parentThreadId]));
    return rawChildren.filter((child) => {
      let cur: string | null = child.id;
      const seen = new Set<string>();
      while (cur && cur !== threadId) {
        if (seen.has(cur) || seen.size >= 64) return false;
        seen.add(cur);
        if (optedOut.has(cur)) return false;
        const assigned = teamNames[cur];
        if (assigned) {
          const rec = roleMap.get(assigned.trim().toLocaleLowerCase());
          if (!rec || (rec.effectiveTitanPrivate ?? rec.titanPrivate)) return false;
        }
        cur = parentOf.get(cur) ?? edges[cur] ?? null;
      }
      return true;
    });
  }, [variant, permissionsReady, rawChildren, roles.data, names.data, lineage.data, threads, threadId]);
  const { byId: detailsById, knownJobs, isLoading, error: detailsError, refetch, refetchRow, canPreview, checking } = useVerifiedDetails(children);

  const groups = new Map<GroupKey, PluginSidebarThread[]>();
  for (const child of children) {
    const key = groupFor(child, detailsById.get(child.id), now, knownJobs.has(child.id));
    groups.set(key, [...(groups.get(key) ?? []), child]);
  }
  for (const list of groups.values()) list.sort((a, b) => b.updatedAt - a.updatedAt);
  if (variant === "page" && renderPage) {
    // Only pass authorized previews to Activity, even if another list still has a cached title.
    const withheld = new Set(rawChildren.map(child => child.id));
    const rows: ActivityHelpers["rows"] = [];
    const refresh = () => Promise.all([names.refetch(), lineage.refetch(), roles.refetch(), refetch()]);
    const placements = resolveTeamPlacements({ threads, chiefThreadId: threadId, teamNames: names.data ?? {},
      roleNames: roles.data?.filter(role => !role.profileOnly).map(role => role.name) ?? [], lineage: lineage.data });
    const unavailable: ReactNode[] = [];
    const links: ReactNode[] = [];
    if (!detailsError && (!isLoading || detailsById.size)) {
      for (const [group, list] of groups) for (const child of list) {
        const details = detailsById.get(child.id);
        if (checking(child.id)) continue;
        if (details?.privacyUnavailable) {
          unavailable.push(<PrivacyUnavailable key={child.id} threadId={child.id} retry={() => refetchRow(child.id)} />);
        } else if (!canPreview(child.id)) {
          links.push(<button type="button" key={child.id} className="min-h-11 px-2 text-xs hover:underline" onClick={() => navigate.toThread(child.id)}>
            {details?.privateHandoff ? "Open private chat" : "Open chat"}
          </button>);
        } else {
          withheld.delete(child.id);
          const placement = placements.get(child.id);
          const bot = placement?.kind === "agent" ? placement.agent : "Chief";
          const actions = <>
            <BotHandoffs threadId={child.id} />
            {group === "needsYou" && details?.inbox.map(item =>
              <InboxEntry key={item.id} child={child} item={item} onDone={() => void refetch()} />)}
          </>;
          rows.push({ child, bot, group, details, actions });
        }
      }
    }
    const notice = permissionsFailed ? <div data-helpers-permissions="error"><PrivacyUnavailable retry={refresh} /></div>
      : permissionsPending ? <p data-helpers-permissions="loading">Checking helpers…</p>
      : children.length && detailsError ? <PrivacyUnavailable retry={refetch} />
      : children.length && isLoading && !detailsById.size ? <p>Checking helpers…</p>
      : unavailable.length ? <div>{unavailable}</div> : null;
    return <div data-parent-board-root="" data-parent-board-page="" data-parent-board={threadId}>
      {renderPage({ rows, withheld, notice, refresh,
        links: links.length ? <details><summary className="min-h-11 cursor-pointer py-3">Other chats ({links.length})</summary>{links}</details> : null,
        alerts: <div className="[&_select]:min-h-11"><AlertsControl threadId={threadId} /></div>,
      })}
    </div>;
  }
  const count = (key: GroupKey) => groups.get(key)?.length ?? 0;
  const titleParts: [GroupKey, (n: number) => string][] = [
    ["needsYou", (n) => `${n} need${n === 1 ? "s" : ""} you`],
    ["running", (n) => `${n} running`],
    ["stopped", (n) => `${n} stopped`],
    ["review", (n) => `${n} awaiting review`],
    ["reviewChanges", (n) => `${n} need review fixes`],
    ["reviewBlocked", (n) => `${n} review blocked`],
    ["unverified", (n) => `${n} awaiting verification`],
    ["doneToday", (n) => `${n} done today`],
  ];
  const title = children.length === 0
    ? "No helpers yet"
    : titleParts.flatMap(([key, fmt]) => (count(key) ? [fmt(count(key))] : [])).join(" · ") || "All quiet";

  if (variant === "urgent" && count("needsYou") === 0) return null;
  const content = (
    <div
      ref={contentRef}
      className={inline ? "space-y-3 text-sm" : "space-y-3 overflow-y-auto px-3 pt-1 pb-2 text-sm"}
      style={inline ? undefined : { maxHeight: "min(40vh, 360px)" }}
      data-parent-board={threadId}
    >
      {permissionsFailed ? (
        <div data-helpers-permissions="error">
          <PrivacyUnavailable retry={() => Promise.all([names.refetch(), lineage.refetch(), roles.refetch()])} />
        </div>
      ) : permissionsPending ? (
        <p className="text-xs text-muted-foreground" data-helpers-permissions="loading">Checking helpers…</p>
      ) : children.length === 0 ? (
        <p className="text-xs text-muted-foreground">Helpers this thread starts will show up here, with anything that needs you at the top.</p>
      ) : null}
      {children.length > 0 && detailsError ? (
        <PrivacyUnavailable retry={refetch} />
      ) : children.length > 0 && isLoading && !detailsById.size ? (
        <p className="text-xs text-muted-foreground">Checking helpers…</p>
      ) : GROUP_ORDER.map((key) => {
        const list = groups.get(key);
        if (!list?.length) return null;
        const collapsed = key === "earlier" && !showEarlier;
        return (
          <section key={key} aria-label={groupTitles[key]}>
            <h3 className={`mb-1 text-[11px] font-semibold uppercase tracking-wide ${key === "needsYou" ? "text-destructive" : "text-muted-foreground"}`}>
              {key === "earlier" ? (
                <button
                  type="button"
                  className="uppercase outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  aria-expanded={!collapsed}
                  onClick={() => setShowEarlier(!showEarlier)}
                >
                  {groupTitles[key]} · {list.length}
                </button>
              ) : `${groupTitles[key]} · ${list.length}`}
            </h3>
            {!collapsed && (
              <ul className="m-0 list-none space-y-1.5 p-0">
                {list.map((child) => {
                  const details = detailsById.get(child.id);
                  if (checking(child.id)) return (
                    <li key={child.id} className="min-h-11 text-sm text-muted-foreground">Checking helper…</li>
                  );
                  if (details?.privacyUnavailable) return (
                    <li key={
                      child.id}><PrivacyUnavailable threadId={child.id} retry={() => refetchRow(child.id)} /></li>
                  );
                  if (!canPreview(child.id)) return (
                    <li key={child.id}>
                      <button type="button" className="min-h-11 text-sm font-medium hover:underline" onClick={() => navigate.toThread(child.id)}>
                        {details?.privateHandoff ? "Open private chat" : "Open chat"}
                      </button>
                    </li>
                  );
                  return (
                    <li key={child.id} className="min-w-0">
                      <BotHandoffs threadId={child.id} />
                      <div className="flex min-w-0 items-baseline gap-2">
                        <button
                          type="button"
                          className="min-w-0 truncate text-left text-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => navigate.toThread(child.id)}
                          title={child.displayTitle}
                        >
                          {child.displayTitle}
                        </button>
                        <span className="ml-auto shrink-0 text-[10px] tabular-nums text-muted-foreground">{relativeTime(child.updatedAt, now)}</span>
                      </div>
                      {(key !== "needsYou" || !details?.inbox.length) && (
                        <p className="line-clamp-2 text-xs text-muted-foreground">{lineFor(child, details, knownJobs.has(child.id), isLoading)}</p>
                      )}
                      {key === "needsYou" && details?.inbox.map((item) => (
                        <InboxEntry key={item.id} child={child} item={item} onDone={() => void refetch()} />
                      ))}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
      <AlertsControl threadId={threadId} />
    </div>
  );
  if (inline) {
    const board = <div ref={rootRef} data-parent-board-root="" data-parent-board-page="">{content}</div>;
    if (variant === "page") return board;
    if (!children.length) return null;
    const waiting = count("needsYou");
    const running = count("running");
    return (
      <details className="hotz-workline" data-hotz-workline="">
        <summary>
          <span className="hotz-work-dots" aria-hidden="true"><i /><i /><i /></span>
          {waiting ? `${waiting} ${waiting === 1 ? "helper needs" : "helpers need"} you` : running ? `Working with ${running} ${running === 1 ? "helper" : "helpers"}` : "See work and results"}
        </summary>
        {board}
      </details>
    );
  }
  return (
    <div ref={rootRef} data-parent-board-root="">
      {variant === "card" && lineage.data && (
        <MissionStrip children={children.filter(child => canPreview(child.id))} details={detailsById} knownJobs={knownJobs} names={names.data ?? {}} optedOut={new Set(lineage.data.optedOut)} now={now} />
      )}
      <CollapsibleStackCard key={collapseKey} label="Helpers board" title={`Helpers: ${title}`} icon="ListTodo" isActive={count("running") > 0}>
        {content}
      </CollapsibleStackCard>
    </div>
  );
}

export function ParentBoardBanner() {
  const trial = useHotzTrial();
  const { scope } = useComposer();
  const query = useSharedNullRpcQuery(parentThreadContract, "listParentThreads");
  const mode = useSharedNullRpcQuery(teamContract, "getSimpleMode");
  const names = useSharedNullRpcQuery(teamContract, "listTeamNames");
  const { threads } = useSidebarThreads();
  const { names: roleNames } = useRoles();
  const { lineage } = useLineage();
  const placements = resolveTeamPlacements({ threads, chiefThreadId: mode.data?.chiefThreadId ?? null, teamNames: names.data ?? {}, roleNames, lineage });
  if (scope.kind !== "thread" || !query.data?.includes(scope.threadId)) return null;
  const simpleChief = (mode.data?.on === true || trial) && (mode.data?.chiefThreadId === scope.threadId || placements.get(scope.threadId)?.kind === "chief");
  return <ParentBoard threadId={scope.threadId} variant={simpleChief ? "urgent" : "card"} />;
}
