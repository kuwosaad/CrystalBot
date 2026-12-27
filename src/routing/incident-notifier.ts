import { existingThread } from "../chat/chat-menu";
import { indexChiefChats, owningChief, type ChiefChats } from "../chief/chief-chats";
import type { BbPluginApi, PluginTurnFailedEvent } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { latestRoleSegment } from "../bots/role-switch";
import { captureEnabled } from "../memory/titan-capture";
import { rejectedBeforeAcceptance } from "./send-outcome";
import { chiefRateLimitPrompt, type ManualDecisionRequest } from "../decisions/manual-decisions-contract";

/**
 * One notifier for every automatic helper alert to the coordinator (Chief):
 * two failed turns in a row, a structured rate limit (grouped by provider),
 * five minutes without progress, and a quiet "stuck" helper that finished
 * without telling anyone. Detectors only queue incidents. One 30-second pass
 * rechecks each incident, then sends at most one digest message. The
 * coordinator gets at most LIMIT messages per rolling hour; the rest wait on
 * one quiet inline notice that costs no model turn. Batch reports, review
 * results and the user's answers are results, not alerts, and do not count.
 *
 * Privacy is unchanged from the three watchers this replaces: opted-out chats
 * are silent, and private bots, managed reviewers and unknown capture get
 * "needs attention" with no reason. Stored records hold ids, turn numbers,
 * request ids and times, never job content.
 */

export const LIMIT = 6;
export const WINDOW_MS = 60 * 60_000;
export const PASS_MS = 30_000;
export const STALL_MS = 5 * 60_000;
export const GRACE_MS = 2 * 60_000;
const WATCH_EVERY_MS = 60_000;
const FRESH_MS = 5 * 60_000;
const GIVE_UP_MS = 10 * 60_000;
const KEEP_MS = 24 * 60 * 60_000;

const QUEUE = "incident:queue";
const SENT = "incident:sent";
const OUTBOX = "incident:outbox";
const WATCH = "mission-watch:";
const FINISH = "quiet-finish:";
const SINCE = "quiet-finish-since";
const LIMITED = "rate-limit:incident:";
const LEGACY_OUTBOX = "rate-limit:outbox:";

export type IncidentKind = "failed-twice" | "rate-limit" | "stall" | "finished";
const RANK: Record<IncidentKind, number> = { "failed-twice": 0, "rate-limit": 1, stall: 2, finished: 3 };
const kind = z.enum(["failed-twice", "rate-limit", "stall", "finished"]);
const queued = z.object({ key: z.string(), kind, subject: z.string().max(128), threads: z.array(z.string()).max(200), refs: z.record(z.string(), z.union([z.string(), z.number()])), at: z.number() });
type Queued = z.infer<typeof queued>;
const queueSchema = z.record(z.string(), queued);
// `keys` are the queued alerts this send took; older outboxes have none.
const outboxSchema = z.object({ chief: z.string(), batch: z.string(), state: z.literal("sending"), keys: z.array(z.string()).max(200).optional() });
const watchSchema = z.object({ lastActivity: z.number(), failures: z.number().int().min(0).max(2), lastFailure: z.string().max(128).nullable(), alerted: z.enum(["stall", "failures"]).nullable(), cursor: z.number().int().nonnegative().default(0) }).strict();
type WatchRecord = z.infer<typeof watchSchema>;
const markerSchema = z.object({ seq: z.number().int().nonnegative(), due: z.number(), at: z.number(), state: z.enum(["pending", "sending", "sent"]) }).strict();
type Marker = z.infer<typeof markerSchema>;
const limitedSchema = z.object({ requestId: z.string(), provider: z.string().nullable(), reset: z.number().int().nonnegative().max(8.64e15).nullable(), at: z.number(), resolved: z.boolean(), batch: z.string().nullable() });
type Limited = z.infer<typeof limitedSchema>;
type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["get"]>>;

const PROGRESS_TYPES = [
  "item/started", "item/completed", "item/agentMessage/delta", "item/reasoning/summaryTextDelta",
  "item/reasoning/textDelta", "item/commandExecution/outputDelta", "item/fileChange/outputDelta",
  "item/mcpToolCall/progress", "item/toolCall/progress", "item/plan/delta",
  "item/backgroundTask/progress", "item/backgroundTask/completed", "item/delegation/progress", "item/delegation/completed",
] as const;
const TURN_TYPES = ["turn/completed", "system/thread/interrupted", "turn/started", "client/turn/requested"] as const;
const running = (thread: { runtime: { displayStatus: string } }) => ["active", "starting", "stopping"].includes(thread.runtime.displayStatus);

export interface IncidentPolicy {
  optedOut: () => Promise<readonly string[]>;
  managedReviewers: () => Promise<ReadonlySet<string>>;
  isPrivateRoleHelper: (id: string) => Promise<boolean>;
  /** Waiting in a helper batch, which reports once for the whole group. */
  inBatch: (id: string) => Promise<boolean>;
  /** Has a review the gate has not finished delivering; the gate sends its own notices. */
  reviewWaiting: (id: string) => Promise<boolean>;
}

export function registerIncidentNotifier(bb: BbPluginApi, deps: {
  coordinator: () => Promise<string | null>;
  conversations?: (current: string | null) => Promise<ChiefChats>;
  policy: IncidentPolicy;
  /** A quiet inline notice. It never starts a model turn. */
  card: (request: ManualDecisionRequest) => unknown;
}, options: { now?: () => number; stallMs?: number; graceMs?: number; limit?: number; windowMs?: number; watchEveryMs?: number } = {}) {
  const now = options.now ?? Date.now;
  const stallMs = options.stallMs ?? STALL_MS;
  const graceMs = options.graceMs ?? GRACE_MS;
  const limit = options.limit ?? LIMIT;
  const windowMs = options.windowMs ?? WINDOW_MS;
  const { policy } = deps;
  const kv = bb.storage.kv;
  let disposed = false;
  let serial = Promise.resolve();
  const warn = (error: unknown) => bb.log.warn(`Incident notices: ${error instanceof Error ? error.message.slice(0, 200) : "unavailable"}`);
  function run<T>(task: () => Promise<T>) {
    const result = serial.then(() => (disposed ? undefined : task()));
    serial = result.then(() => undefined, warn);
    return result;
  }
  const card = (request: ManualDecisionRequest) => { try { deps.card(request); } catch (error) { warn(error); } };

  // Hosts without a team registry can only identify chats observed as coordinator.
  const observedChiefs = new Set<string>();
  const initialChief = deps.conversations ? null : deps.coordinator().catch(() => null);
  async function activeChats(current: string) {
    if (!deps.conversations) {
      const first = await initialChief;
      if (first) observedChiefs.add(first);
      observedChiefs.add(current);
    }
    const known = await (deps.conversations?.(current) ?? indexChiefChats(kv, observedChiefs));
    const active = new Map<string, readonly string[]>();
    for (const chain of new Set(known.values())) {
      const latest = chain.at(-1)!;
      const row = await existingThread(bb, latest);
      if (!row || row.archivedAt || row.deletedAt || row.visibility === "hidden") continue;
      for (const id of chain) active.set(id, chain);
    }
    return active;
  }

  // ---- queue ----------------------------------------------------------------
  async function readQueue(): Promise<Record<string, Queued>> {
    const parsed = queueSchema.safeParse(await kv.get(QUEUE));
    return parsed.success ? parsed.data : {};
  }
  async function add(item: Omit<Queued, "key" | "at">) {
    const queue = await readQueue();
    const key =
      `${item.kind}:${item.subject}`;
    const old = queue[key];
    queue[key] = old
      ? { ...old, threads: [...new Set([...old.threads, ...item.threads])].slice(0, 200), refs: { ...old.refs, ...item.refs } }
      : { ...item, key, at: now() };
    await kv.set(QUEUE, queue);
  }

  // ---- membership and privacy (copied unchanged from the old watchers) ------
  async function membership() {
    const [optedOut, reviewers] = await Promise.all([policy.optedOut(), policy.managedReviewers()]);
    return { excluded: new Set(optedOut.filter((id) => !reviewers.has(id))), optedOut: new Set(optedOut), reviewers };
  }
  type Membership = Awaited<ReturnType<typeof membership>>;
  async function privateRole(id: string): Promise<boolean | null> {
    return policy.isPrivateRoleHelper(id).catch(() => null);
  }
  /** The helper's own row and whether any step up to the coordinator is private, or null when it is not watched. */
  async function stillManaged(id: string, chief: string, { excluded, reviewers }: Membership) {
    const seen = new Set<string>();
    let current = id;
    let first: Thread | null = null;
    let privatePath = false;
    while (current !== chief && seen.size < 64 && !seen.has(current)) {
      seen.add(current);
      const thread = await bb.sdk.threads.get({ threadId: current });
      first ??= thread;
      if (thread.archivedAt || thread.deletedAt || excluded.has(current) || !thread.parentThreadId) return null;
      const rolePrivacy = await privateRole(current);
      // Private roles, unknown privacy and managed reviewers only ever get a generic notice.
      if (rolePrivacy !== false || reviewers.has(current)) privatePath = true;
      if (thread.parentNotifications === "off" && rolePrivacy !== true && !reviewers.has(current)) return null;
      current = thread.parentThreadId;
      if (current !== chief && await latestRoleSegment(kv, current) === chief) current = chief;
    }
    return current === chief && first ? { thread: first, privatePath } : null;
  }

  // ---- stall and failed-twice ----------------------------------------------
  const managed = new Set<string>();
  const watchCache = new Map<string, WatchRecord>();
  const observed = new Map<string, number>();
  const watchWrites = new Map<string, Promise<void>>();
  let watchRowsPossible = true;
  let lastWatch = Number.NEGATIVE_INFINITY;
  const freshWatch = (): WatchRecord => ({ lastActivity: now(), failures: 0, lastFailure: null, alerted: null, cursor: 0 });
  async function readWatch(id: string) {
    const hit = watchCache.get(id);
    if (hit) return hit;
    const parsed = watchSchema.safeParse(await kv.get(WATCH + id));
    const value = parsed.success ? parsed.data : freshWatch();
    if (!parsed.success) await kv.set(WATCH + id, value);
    watchRowsPossible = true;
    watchCache.set(id, value);
    return value;
  }
  function changeWatch(id: string, fn: (record: WatchRecord) => WatchRecord) {
    const previous = watchWrites.get(id) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(async () => {
      const value = fn(await readWatch(id));
      watchCache.set(id, value);
      await kv.set(WATCH + id, value);
      watchRowsPossible = true;
    });
    watchWrites.set(id, next);
    void next.catch(warn).finally(() => { if (watchWrites.get(id) === next) watchWrites.delete(id); });
    return next;
  }
  bb.events.on("experimental_thread.events", ({ thread, sequence }) => {
    if (managed.has(thread.id)) observed.set(thread.id, Math.max(observed.get(thread.id) ?? 0, sequence));
  });
  bb.events.on("thread.active", ({ thread }) => {
    if (!managed.has(thread.id)) return;
    const at = now();
    void changeWatch(thread.id, (record) => ({ ...record, lastActivity: Math.max(record.lastActivity, at), alerted: record.alerted === "stall" ? null : record.alerted }));
  });
  async function descendants(chats: ChiefChats, { excluded, reviewers }: Membership) {
    const found = new Map<string, Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number]>();
    const queue = [...chats.keys()];
    while (queue.length && found.size < 2000) {
      const parentThreadId = queue.shift()!;
      for (let offset = 0; offset < 2000; offset += 200) {
        const page = await bb.sdk.threads.list({ parentThreadId, includeHidden: true, archived: false, limit: 200, offset });
        for (const child of page) {
          if (child.archivedAt || child.deletedAt || excluded.has(child.id) || found.has(child.id) || chats.has(child.id)) continue;
          if (child.parentNotifications === "off" && !reviewers.has(child.id) && await privateRole(child.id) !== true) continue;
          found.set(child.id, child);
          queue.push(child.id);
        }
        if (page.length < 200) break;
      }
    }
    return found;
  }
  async function refreshProgress(id: string) {
    await watchWrites.get(id);
    const record = await readWatch(id);
    const seen = observed.get(id) ?? record.cursor;
    // The SDK filters server-side and returns only the latest qualifying event. Its payload is never read.
    const [event] = await bb.sdk.threads.events.list({ threadId: id, afterSeq: String(record.cursor), types: PROGRESS_TYPES, order: "desc", limit: "1" });
    const cursor = Math.max(record.cursor, seen, event?.seq ?? 0);
    const at = event ? Math.min(event.createdAt, now()) : record.lastActivity;
    if (cursor === record.cursor && at <= record.lastActivity) return;
    await changeWatch(id, (current) => ({
      ...current, cursor: Math.max(current.cursor, cursor), lastActivity: Math.max(current.lastActivity, at),
      alerted: at > current.lastActivity && current.alerted === "stall" ? null : current.alerted,
    }));
  }
  /** The alert line for a stall or repeated failure when it is still true right now, else null. */
  async function watchLine(id: string, reason: "stall" | "failures", chief: string): Promise<string | null> {
    const current = await membership().then((fresh) => stillManaged(id, chief, fresh)).catch(() => null);
    if (!current) return null;
    const live = running(current.thread);
    if (reason === "stall" && !live) return null;
    // Native requests remain on the existing approval path.
    const [interactions, sourceCapture, retry] = await Promise.all([
      bb.sdk.threads.interactions.list({ threadId: id }).catch(() => null),
      captureEnabled(bb, id),
      current.thread.status === "error" ? bb.sdk.plugins.callRpc({ pluginId: "provider-retry", method: "decision.get", input: { threadId: id }, outputSchema: z.unknown() }).catch(() => null) : Promise.resolve(null),
    ]);
    const retrying = z.object({ decision: z.object({ kind: z.literal("retry") }).passthrough() }).safeParse(retry).success;
    if (!interactions || interactions.some((item) => item.status === "pending") || (current.thread as { hasPendingInteraction?: boolean }).hasPendingInteraction || retrying) return null;
    if (reason === "stall" && (observed.get(id) ?? 0) > (await readWatch(id)).cursor) {
      try { await refreshProgress(id); } catch { return null; }
    }
    await watchWrites.get(id);
    const latest = await readWatch(id);
    if ((reason === "stall" && now() - latest.lastActivity < stallMs) || (reason === "failures" && latest.failures < 2)) return null;
    const detailed = !current.privatePath && sourceCapture === true && await captureEnabled(bb, id) === true;
    return detailed
      ? `Helper @thread:${id} ${reason === "stall" ? "has produced no activity for five minutes" : "has failed twice"}. Open the thread and investigate.`
      : `Helper @thread:${id} needs attention.`;
  }
  async function watchScan(chats: ChiefChats) {
    const found = await descendants(chats, await membership());
    managed.clear();
    for (const id of found.keys()) managed.add(id);
    for (const id of watchCache.keys()) if (!found.has(id)) watchCache.delete(id);
    for (const id of observed.keys()) if (!found.has(id)) observed.delete(id);
    // Remove old records, including archived or detached helpers, without scanning their content.
    if (watchRowsPossible) {
      for (const key of await kv.list(WATCH)) if (!found.has(key.slice(WATCH.length))) await kv.delete(key);
      watchRowsPossible = found.size > 0 || watchWrites.size > 0;
    }
    for (const [id, thread] of found) {
      if (disposed) return;
      await watchWrites.get(id);
      const live = running(thread);
      if (!live && thread.status !== "error") continue;
      // A pre-existing ordinary failed chat has no observed failure history.
      if (!live && !watchCache.has(id) && await kv.get(WATCH + id) == null) continue;
      let progressKnown = true;
      if (live) {
        try { await refreshProgress(id); }
        catch (error) { progressKnown = false; warn(error); }
      }
      const record = await readWatch(id);
      const reason = record.failures >= 2 ? "failures" : live && progressKnown && now() - record.lastActivity >= stallMs ? "stall" : null;
      if (!reason || record.alerted) continue;
      let chief: string | null;
      try {
        chief = await owningChief(bb, chats, id);
      } catch (error) {
        warn(error);
        continue;
      }
      if (!chief || !await watchLine(id, reason, chief)) continue;
      await add({ kind: reason === "failures" ? "failed-twice" : "stall", subject: id, threads: [id], refs: {} });
      await changeWatch(id, (value) => ({ ...value, alerted: reason }));
    }
  }

  // ---- quiet finishes ---------------------------------------------------------
  // Only finishes after the first start count, so installing never reports old work.
  const since = (async () => {
    const saved = await kv.get(SINCE);
    if (typeof saved === "number") return saved;
    await kv.set(SINCE, now());
    return now();
  })();
  const pending = new Map<string, number>();
  let nextCleanup = 0;
  async function readMarker(id: string) {
    const parsed = markerSchema.safeParse(await kv.get(FINISH + id));
    return parsed.success ? parsed.data : null;
  }
  async function completedTurn(id: string) {
    const [event] = await bb.sdk.threads.events.list({ threadId: id, types: TURN_TYPES, order: "desc", limit: "1" });
    return event?.type === "turn/completed" && event.data.status === "completed" ? event : null;
  }
  async function arm(thread: { id: string; parentThreadId: string | null; parentNotifications: string }) {
    if (!thread.parentThreadId || thread.parentNotifications !== "stuck") return;
    const chief = await deps.coordinator();
    if (!chief || !(await activeChats(chief)).has(thread.parentThreadId)) return;
    const turn = await completedTurn(thread.id);
    if (!turn || turn.createdAt < await since || now() - turn.createdAt > FRESH_MS) return;
    const previous = await readMarker(thread.id);
    if (previous && previous.seq >= turn.seq) return;
    const due = now() + graceMs;
    await kv.set(FINISH + thread.id, { seq: turn.seq, at: now(), due, state: "pending" } satisfies Marker);
    pending.set(thread.id, due);
  }
  /** Whether Chief already heard, from the helper since its turn began or from any notice naming it since it finished. */
  async function toldChief(id: string, chief: string, turnSeq: number, finishedAt: number) {
    const [begin] = await bb.sdk.threads.events.list({ threadId: id, types: ["turn/started"], beforeSeq: turnSeq, order: "desc", limit: "1" });
    if (!begin) return null;
    const names = (value: unknown) => JSON.stringify(value).includes(id);
    // Queue first: a report Chief picks up in between has left the queue but is in the history by then.
    const queuedMessages = await bb.sdk.threads.queuedMessages.list({ threadId: chief });
    const sent = await bb.sdk.threads.events.list({ threadId: chief, types: ["client/turn/requested"], order: "desc", limit: "100" });
    if (queuedMessages.some((entry) => entry.senderThreadId === id || names(entry))) return true;
    if (sent.some((event) => event.type === "client/turn/requested" && ((event.data.senderThreadId === id && event.createdAt >= begin.createdAt)
      || (event.createdAt >= finishedAt && names(event.data))))) return true;
    // A full page with nothing older than the turn start cannot prove silence.
    return sent.length >= 100 && sent.every((event) => event.createdAt >= begin.createdAt) ? null : false;
  }
  /** The finish line when every condition holds right now, else null. Any fact it cannot read means no notice. */
  async function finishLine(id: string, seq: number, chief: string): Promise<string | null> {
    const thread = await bb.sdk.threads.get({ threadId: id });
    if (thread.archivedAt || thread.deletedAt || !thread.parentThreadId || thread.parentNotifications !== "stuck") return null;
    if (await latestRoleSegment(kv, thread.parentThreadId) !== chief) return null;
    if (thread.status !== "idle" || thread.runtime.displayStatus !== "idle" || thread.queuedMessageCount > 0) return null;
    const [optedOut, reviewers, isPrivate, batched, review, interactions] = await Promise.all([
      policy.optedOut(), policy.managedReviewers(), policy.isPrivateRoleHelper(id), policy.inBatch(id), policy.reviewWaiting(id),
      bb.sdk.threads.interactions.list({ threadId: id }),
    ]);
    if (optedOut.includes(id) || reviewers.has(id) || isPrivate || batched || review) return null;
    if (interactions.some((item) => item.status === "pending")) return null;
    // A newer turn, an interruption or a failure since then means this finish is no longer the news.
    const turn = await completedTurn(id);
    if (!turn || turn.seq !== seq) return null;
    if (await toldChief(id, chief, seq, turn.createdAt) !== false) return null;
    return `Helper @thread:${id} finished. Read its result and carry on with the next step.`;
  }
  async function finishScan(chats: ChiefChats) {
    // Rebuild from durable markers on startup and sweep expired rows hourly.
    if (now() >= nextCleanup) {
      for (const key of await kv.list(FINISH)) {
        if (disposed) return;
        const id = key.slice(FINISH.length);
        const marker = await readMarker(id);
        if (!marker || now() - marker.at > KEEP_MS) await kv.delete(key);
        else if (marker.state === "pending") pending.set(id, marker.due);
      }
      nextCleanup = now() + 3_600_000;
    }
    for (const [id, due] of pending) {
      if (disposed) return;
      if (now() < due) continue;
      const key = FINISH + id;
      const marker = await readMarker(id);
      if (!marker) { pending.delete(id); continue; }
      if (marker.state !== "pending") { pending.delete(id); continue; }
      if (now() < marker.due) continue;
      if (now() - marker.due > GIVE_UP_MS) { await kv.delete(key); pending.delete(id); continue; }
      // Handled either way, so the same turn is never reconsidered.
      let chief: string | null;
      try {
        chief = await owningChief(bb, chats, id);
      } catch (error) {
        warn(error);
        continue;
      }
      const line = chief && await finishLine(id, marker.seq, chief).catch((error: unknown) => { warn(error); return null; });
      if (line) await add({ kind: "finished", subject: id, threads: [id], refs: { [id]: marker.seq } });
      await kv.set(key, { ...marker, state: "sent" } satisfies Marker);
      pending.delete(id);
    }
  }
  bb.events.on("thread.idle", ({ thread }) => {
    if (managed.has(thread.id)) void changeWatch(thread.id, (record) => ({ ...freshWatch(), cursor: record.cursor }));
    void run(() => arm(thread)).catch(warn);
  });

  // ---- rate limits ------------------------------------------------------------
  async function readLimited(id: string) {
    const value = limitedSchema.safeParse(await kv.get(LIMITED + id));
    return value.success ? value.data : null;
  }
  /** An explicit hold on any ancestor wins. Private roles and managed reviewers keep only a generic notice. */
  async function limitEligible(id: string, chief: string) {
    const { optedOut, reviewers } = await membership();
    let current: string | null = id;
    const seen = new Set<string>();
    let privatePath = false;
    while (current && current !== chief) {
      if (seen.has(current) || seen.size >= 64) return null;
      seen.add(current);
      const thread: Thread = await bb.sdk.threads.get({ threadId: current });
      if (thread.archivedAt || thread.deletedAt) return null;
      const rolePrivacy = await privateRole(current);
      const reviewer = reviewers.has(current);
      if ((optedOut.has(current) || thread.parentNotifications === "off") && !reviewer && rolePrivacy !== true) return null;
      privatePath ||= rolePrivacy !== false || reviewer;
      current = thread.parentThreadId;
    }
    return { thread: await bb.sdk.threads.get({ threadId: id }), privatePath };
  }
  async function currentLimit(id: string, item: Limited, chief: string) {
    const allowed = await limitEligible(id, chief);
    if (!allowed) return null;
    if (allowed.thread.status !== "error" || (item.provider !== null && allowed.thread.providerId !== item.provider)) return null;
    if (allowed.thread.failedTurn?.turnRequestId !== item.requestId) return null;
    const [interactions, queue] = await Promise.all([
      bb.sdk.threads.interactions.list({ threadId: id }),
      bb.sdk.threads.queuedMessages.list({ threadId: id }),
    ]);
    if (interactions.some((interaction) => interaction.status === "pending") || queue.some((entry) => entry.waitingOn?.kind === "plugin")) return null;
    return allowed;
  }
  /** `detailed` lines may name the provider; a private one must not even be filed under "rate limit". */
  async function limitLine(id: string, requestId: string, chief: string): Promise<{ text: string; detailed: boolean } | null> {
    const item = await readLimited(id);
    if (!item || item.resolved || item.requestId !== requestId) return null;
    const current = await currentLimit(id, item, chief);
    if (!current) return null;
    const detailed = !current.privatePath && await captureEnabled(bb, id) === true;
    return detailed
      ? { detailed, text: `@thread:${id}: rate limit on ${current.thread.providerId.replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 80)}, reset ${item.reset === null ? "unknown" : new Date(item.reset).toISOString()}.` }
      : { detailed, text: `@thread:${id}: needs attention (private; check status in the source chat).` };
  }
  let limitsPossible = true;
  async function observe(event: PluginTurnFailedEvent) {
    if (event.errorInfo?.category !== "rate-limit") {
      if (await readLimited(event.threadId)) await kv.delete(LIMITED + event.threadId);
      if (managed.has(event.threadId)) {
        await changeWatch(event.threadId, (record) => event.requestId === record.lastFailure ? record : {
          ...record, lastActivity: now(), failures: Math.min(2, record.failures + 1), lastFailure: event.requestId,
        });
      }
      return;
    }
    const provider = await bb.sdk.threads.get({ threadId: event.threadId }).then((thread) => thread.providerId, () => null);
    const resets = event.rateLimits?.windows.filter((window) => window.status === "blocked" && window.resetsAtMs !== null && Number.isFinite(window.resetsAtMs) && window.resetsAtMs >= 0 && window.resetsAtMs <= 8.64e15).map((window) => window.resetsAtMs!) ?? [];
    const reset = resets.length ? Math.max(...resets) : null;
    limitsPossible = true;
    const previous = await readLimited(event.threadId);
    if (previous?.requestId === event.requestId) return;
    if (previous && !previous.resolved && (provider === null || previous.provider === null || previous.provider === provider)) {
      await kv.set(LIMITED + event.threadId, { ...previous, provider: provider ?? previous.provider, requestId: event.requestId, reset: reset ?? previous.reset });
      // Still waiting to be sent (for example, held by the hourly budget): follow the newest request, or it would be dropped.
      const queue = await readQueue();
      let followed = false;
      for (const item of Object.values(queue)) {
        if (item.kind === "rate-limit" && item.refs[event.threadId] !== undefined) { item.refs[event.threadId] = event.requestId; followed = true; }
      }
      if (followed) await kv.set(QUEUE, queue);
      return;
    }
    await kv.set(LIMITED + event.threadId, { requestId: event.requestId, provider, reset, at: now(), resolved: false, batch: null } satisfies Limited);
  }
  async function limitScan(chats: ChiefChats, fallback: string) {
    if (!limitsPossible) return;
    const keys = await kv.list(LIMITED);
    limitsPossible = keys.length > 0;
    for (const key of keys) {
      if (disposed) return;
      const id = key.slice(LIMITED.length);
      const item = await readLimited(id);
      if (!item || item.resolved || item.batch) continue;
      let owner: string | null;
      try {
        owner = await owningChief(bb, chats, id);
      } catch (error) {
        warn(error);
        continue;
      }
      const chief = owner ?? fallback;
      if (id === chief) {
        if (!await currentLimit(id, item, chief)) continue;
        // A limited Chief cannot process its own alert. Save one quiet decision without starting a turn.
        const cardKey =
          `rate-limit-chief:${item.requestId}`;
        card({ threadId: chief, key: cardKey, ...chiefRateLimitPrompt });
        await kv.set(key, { ...item, batch: cardKey });
        continue;
      }
      if (!await currentLimit(id, item, chief)) continue;
      await add({ kind: "rate-limit", subject: id, threads: [id], refs: { [id]: item.requestId } });
      await kv.set(key, { ...item, batch: "queued" });
    }
  }
  bb.events.on("turn.failed", (event) => run(() => observe(event)));
  for (const name of ["thread.idle", "thread.archived", "thread.deleted"] as const) {
    bb.events.on(name, ({ thread }) => run(async () => { if (await readLimited(thread.id)) await kv.delete(LIMITED + thread.id); }));
  }

  // ---- sending ------------------------------------------------------------------
  function uncertain(batch: string, chief: string) {
    card({ threadId: chief, key:
      `incident-delivery:${batch}`, question: "BB could not confirm delivery of an automatic helper alert. Check this chat and current helper status before sending another notice or changing any harness.", choices: ["Check current status", "Leave it for now"] });
  }
  let legacyRecovered = false;
  /** A crash after a send was accepted can't be told apart from a lost reply: never send that digest again. */
  async function recoverOutbox() {
    const saved = outboxSchema.safeParse(await kv.get(OUTBOX));
    if (saved.success) {
      // The alerts it carried may or may not have gone out: drop them from the queue, ask once instead.
      const queue = await readQueue();
      for (const key of saved.data.keys ?? []) delete queue[key];
      await kv.set(QUEUE, queue);
      uncertain(saved.data.batch, saved.data.chief);
      await kv.delete(OUTBOX);
    }
    if (legacyRecovered) return;
    // Carried over from the rate-limit notices this replaces.
    for (const key of await kv.list(LEGACY_OUTBOX)) {
      const legacy = z.object({ chief: z.string(), state: z.string() }).safeParse(await kv.get(key));
      if (legacy.success && legacy.data.state === "sending") uncertain(key.slice(LEGACY_OUTBOX.length), legacy.data.chief);
      await kv.delete(key);
    }
    legacyRecovered = true;
  }
  /** `rateLimit` is true only for a line that may be shown as a rate limit (public, capture on). */
  async function lineFor(item: Queued, id: string, chief: string): Promise<{ text: string; rateLimit: boolean } | null> {
    const ref = item.refs[id];
    if (item.kind === "rate-limit") {
      const line = typeof ref === "string" ? await limitLine(id, ref, chief) : null;
      return line && { text: line.text, rateLimit: line.detailed };
    }
    const line = item.kind === "finished"
      ? typeof ref === "number" ? await finishLine(id, ref, chief) : null
      : await watchLine(id, item.kind === "stall" ? "stall" : "failures", chief);
    // Not true right now: let the watcher raise it again if it comes back.
    if (!line && item.kind !== "finished") await changeWatch(id, (value) => ({ ...value, alerted: null }));
    return line ? { text: line, rateLimit: false } : null;
  }
  async function flush(chats: ChiefChats, fallback: string, queued: Queued[]) {
    // Split older provider-wide queue entries before claiming any outbox keys.
    const queue: Record<string, Queued> = {};
    const destinations = new Map<string, string>();
    for (const item of queued) {
      for (const id of item.threads) {
        const key = `${item.kind}:${id}`;
        queue[key] = { ...item, key, subject: id, threads: [id], refs: item.refs[id] === undefined ? {} : { [id]: item.refs[id] } };
        let owner: string | null;
        try {
          owner = await owningChief(bb, chats, id);
        } catch (error) {
          warn(error);
          continue;
        }
        destinations.set(key, owner ?? fallback);
      }
    }
    await kv.set(QUEUE, queue);
    let result: "held" | "nothing" = "nothing";
    for (const chief of new Set(destinations.values())) {
      const items = Object.values(queue).filter(item => destinations.get(item.key) === chief);
      const status = await sendDigest(chief, items, queue);
      if (status === "held") result = status;
      else if (status !== "nothing") return status;
    }
    return result;
  }

  async function sendDigest(chief: string, items: Queued[], queue: Record<string, Queued>): Promise<"nothing" | "held" | "sent" | "refused" | "unsure"> {
    const live = [];
    for (const item of items) {
      const id = item.subject;
      const line = await lineFor(item, id, chief).catch((error: unknown) => { warn(error); return null; });
      if (!line) delete queue[item.key];
      else live.push({ item, line: { ...line, thread: id } });
    }
    await kv.set(QUEUE, queue);
    if (!live.length || disposed) return "nothing";
    const sent = z.array(z.number()).catch([]).parse(await kv.get(SENT)).filter((at) => now() - at < windowMs);
    const chiefLimited = await readLimited(chief);
    if (sent.length >= limit || (chiefLimited && !chiefLimited.resolved)) {
      // Held alerts stay queued and visible to the user on one card. No model turn is used.
      const count = live.length;
      const why = chiefLimited && !chiefLimited.resolved ? "Chief is rate-limited" : `Chief already had ${limit} automatic alerts in the last hour`;
      card({ threadId: chief, key:
        `incident-held:${chiefLimited && !chiefLimited.resolved ? chiefLimited.requestId : sent[0]}`, question: `${count} helper alert${count === 1 ? " is" : "s are"} waiting because ${why}. They go to Chief as one message when it frees up.`, choices: ["Check status now", "Leave them queued"] });
      return "held";
    }
    live.sort((a, b) => RANK[a.item.kind] - RANK[b.item.kind] || a.item.at - b.item.at);
    const all = live.map(({ line }) => line);
    // Only public, capture-on rate limits are named as such. Private ones join the generic lines,
    // so neither the heading nor the sender reveals why they need a look.
    const limits = all.filter((line) => line.rateLimit);
    const others = all.filter((line) => !line.rateLimit).map((line) => line.text);
    const batch = randomUUID();
    const text = limits.length ? [
      "[Automatic BB rate-limit alert] New agent failures need your attention.", ...limits.map((line) => line.text),
      `Notify the user in plain words. Ask once in this chat during the active turn with key rate-limit:${batch} whether to wait for normal retry or switch harness; include current affected agents, reset times when known, and available harness choices. Reuse that key; do not repeat an existing decision.`,
      "Before asking, and again before acting on an answer, recheck each source thread's latest request, provider, failed status, pending retry and user holds. Drop recovered, moved, superseded or held cases. Read only status, not transcripts or raw errors. For private sources keep the relay generic.",
      "Do not switch automatically, cancel work, alter retries or bypass independent review gates. A switch requires the user's explicit choice of harness. If this notice is delayed, it may already be resolved.",
      ...(others.length ? ["", "[Automatic BB alert] Other helpers need a look.", ...others] : []),
    ].join("\n") : others.length === 1 ? others[0]! : ["[Automatic BB alert] Several helpers need a look.", ...others].join("\n");
    // The outbox comes first: a stop at any later point is reported once, never lost or resent.
    // Then the budget is spent before sending: a lost reply still counts.
    await kv.set(OUTBOX, { chief, batch, state: "sending", keys: live.map(({ item }) => item.key) } satisfies z.infer<typeof outboxSchema>);
    const at = now();
    await kv.set(SENT, [...sent, at]);
    for (const { item } of live) delete queue[item.key];
    await kv.set(QUEUE, queue);
    try {
      await bb.sdk.threads.send({
        threadId: chief, mode: "steer-if-supported",
        ...(limits.length ? { senderThreadId: limits[0]!.thread } : {}),
        input: [{ type: "text", text, mentions: [], visibility: "agent-only" }],
      });
      await kv.delete(OUTBOX);
      return "sent";
    } catch (error) {
      await kv.delete(OUTBOX);
      warn(error);
      if (rejectedBeforeAcceptance(error)) {
        await kv.set(SENT, sent);
        const back = await readQueue();
        for (const { item } of live) back[item.key] = back[item.key] ? { ...item, threads: [...new Set([...item.threads, ...back[item.key]!.threads])] } : item;
        await kv.set(QUEUE, back);
        return "refused";
      }
      uncertain(batch, chief);
      return "unsure";
    }
  }

  /** One pass: notice what changed, recheck everything queued, send at most one message. */
  async function pass() {
    await recoverOutbox();
    const chief = await deps.coordinator();
    if (!chief || disposed) return "nothing" as const;
    const chats = await activeChats(chief);
    if (!chats.has(chief)) return "nothing" as const;
    if (now() - lastWatch >= (options.watchEveryMs ?? WATCH_EVERY_MS)) {
      lastWatch = now();
      await watchScan(chats).catch(warn);
    }
    await finishScan(chats).catch(warn);
    await limitScan(chats, chief).catch(warn);
    const queued = Object.values(await readQueue());
    if (!queued.length) return "nothing" as const;
    // The coordinator may have changed while incidents were read.
    if (disposed || await deps.coordinator() !== chief) return "nothing" as const;
    const fresh = await activeChats(chief);
    if (!fresh.has(chief)) return "nothing" as const;
    return flush(fresh, chief, queued);
  }

  bb.onDispose(async () => { disposed = true; await serial; });
  bb.background.service("incident-notifier", {
    async start(signal) {
      const stop = () => { disposed = true; };
      signal.addEventListener("abort", stop, { once: true });
      try {
        while (!signal.aborted && !disposed) {
          await run(pass).catch(warn);
          await new Promise<void>((done) => {
            const timeout = setTimeout(finish, PASS_MS);
            function finish() { clearTimeout(timeout); signal.removeEventListener("abort", finish); done(); }
            signal.addEventListener("abort", finish, { once: true });
            if (signal.aborted) finish();
          });
        }
      } finally { signal.removeEventListener("abort", stop); disposed = true; }
    },
  });
  return {
    pass: () => run(pass),
    /** Forces the stall and failure scan on the next pass (tests and manual checks). */
    rescan: () => { lastWatch = Number.NEGATIVE_INFINITY; },
  };
}
