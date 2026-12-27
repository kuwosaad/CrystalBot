import { createHash } from "node:crypto";
import { PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { movingRoles } from "../bots/role-handoff";
import { rejectedBeforeAcceptance } from "../routing/send-outcome";
import { batchLandingStatus, reviewNeedsWork } from "../workflows/review-pipeline";

const pending = "helper-batch-pending:";
const completed = "helper-batch-completed:";
// Written just before the send. A marker with no completed marker means a send may have
// happened without being recorded, so the batch is never resent automatically.
const sending = "helper-batch-sending:";
const unconfirmed = "helper-batch-unconfirmed:";
// Rows set aside by `bb team batches --remove`, kept whole so `--restore` can put them back.
const removed = "helper-batch-removed:";
// Written by an older build; current code never reads it.
const legacy = "helper-batch:";
const fullId = /^[0-9a-f]{64}$/;
const threadId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const storedBatch = z.object({ parentId: threadId, helpers: z.array(threadId).min(2).max(12) });
type Batch = z.infer<typeof storedBatch>;

export function createHelperBatches(
  bb: BbPluginApi,
  reviewReady: (id: string) => Promise<boolean> = async () => true,
  /** Tells the coordinator (e.g. a quiet Needs-you item for the parent) that its update may not have arrived. */
  onUnconfirmed?: (batch: { id: string; parentId: string; helpers: readonly string[] }) => Promise<void>,
  routeDelivery?: <T>(parentId: string, send: (destination: string) => Promise<T>) => Promise<T>,
) {
  const kv = bb.storage.kv;
  const inFlight = new Map<string, Promise<void>>();
  // Replacing a parent's older rounds and sending a parent's update take turns, so a replaced round can't send late.
  const parentTurns = new Map<string, Promise<void>>();
  const replacements = new Set<Promise<void>>();
  let generation = 0;
  function replacing(work: () => Promise<void>) {
    generation++;
    const running = work().finally(() => { generation++; replacements.delete(running); });
    replacements.add(running);
    return running;
  }
  async function underParent<T>(parentId: string, work: () => Promise<T>): Promise<T> {
    const previous = parentTurns.get(parentId) ?? Promise.resolve();
    let release!: () => void;
    const tail = previous.then(() => new Promise<void>((resolve) => { release = resolve; }));
    parentTurns.set(parentId, tail);
    await previous;
    try { return await work(); }
    finally { release(); if (parentTurns.get(parentId) === tail) parentTurns.delete(parentId); }
  }
  const batchId = (parentId: string, helpers: readonly string[], round: string) =>
    createHash("sha256").update(JSON.stringify([parentId, helpers, round])).digest("hex");

  function markerDestination(marker: unknown, fallback: string): string {
    if (typeof marker === "object" && marker !== null && "destination" in marker && threadId.safeParse(marker.destination).success) return marker.destination as string;
    return fallback;
  }

  async function markUnconfirmed(id: string, batch: Batch) {
    await kv.set(unconfirmed + id, { ...batch, at: Date.now() });
    await deletePending(pending + id);
    bb.log.warn(`Helper batch ${id.slice(0, 8)} for ${batch.parentId}: delivery unconfirmed. A send may have gone out, so it will not be repeated.`);
    await onUnconfirmed?.({ id, parentId: batch.parentId, helpers: batch.helpers })
      .catch((error: unknown) => bb.log.warn(`Couldn't report unconfirmed helper batch ${id.slice(0, 8)}: ${String(error)}`));
  }

  /**
   * Within one scan pass, a helper whose review gate is not clear is not asked again.
   * A clear answer is asked afresh for every batch, because a send in between may change it.
   */
  function readiness() {
    const notReady = new Set<string>();
    return async (helper: string) => {
      if (notReady.has(helper)) return false;
      const ready = await reviewReady(helper);
      if (!ready) notReady.add(helper);
      return ready;
    };
  }

  async function everyReady(helpers: readonly string[], ready: (id: string) => Promise<boolean>) {
    for (const helper of helpers) if (!(await ready(helper)) && !(await needsReviewWork(helper))) return false;
    return true;
  }

  async function needsReviewWork(helper: string) {
    return reviewNeedsWork(bb, helper);
  }

  function deliver(id: string, batch: Batch, ready: (id: string) => Promise<boolean> = reviewReady) {
    const running = inFlight.get(id);
    if (running) return running;
    const attempt = (async () => {
      if (await kv.get(completed + id)) {
        await deletePending(pending + id);
        return;
      }
      if (await kv.get(unconfirmed + id)) {
        await deletePending(pending + id);
        return;
      }
      const sentMarker = await kv.get(sending + id);
      if (sentMarker) {
        const destination = markerDestination(sentMarker, batch.parentId);
        await markUnconfirmed(id, { ...batch, parentId: destination });
        return;
      }
      const children = await bb.sdk.threads.list({ threadIds: batch.helpers, includeHidden: true, limit: 200 });
      const byId = new Map(children.map((child) => [child.id, child]));
      // A helper moved to another parent still has to finish before the original parent hears about it.
      const liveChildren = children.filter((child) => !child.archivedAt);
      if (liveChildren.some((child) => child.status !== "idle" && child.status !== "error")) return;
      const details = await Promise.all(liveChildren.map((child) => bb.sdk.threads.get({ threadId: child.id })));
      if (details.some((child) => child.status !== "idle" && child.status !== "error" || child.queuedMessageCount > 0)) return;
      if (!(await everyReady(liveChildren.map((child) => child.id), ready))) return;
      const sendTo = async (destination: string) => underParent(batch.parentId, async () => {
        // A newer round may have replaced this one while it was being checked.
        if (!(await kv.get(pending + id))) return;
        const currentChildren = destination === batch.parentId ? children : await bb.sdk.threads.list({ threadIds: batch.helpers, includeHidden: true, limit: 200 });
        const currentById = destination === batch.parentId ? byId : new Map(currentChildren.map((child) => [child.id, child]));
        const lines = await Promise.all(batch.helpers.map(async (helperId) => {
          const child = currentById.get(helperId);
          const status = !child ? "unavailable"
            : child.parentThreadId !== destination && !child.archivedAt ? "moved to another parent"
            : child.archivedAt ? "archived"
            : await batchLandingStatus(bb, helperId) ??
              (child.status === "error" ? "failed" : await needsReviewWork(helperId) ? "review needs work" : "turn ended");
          return `- @thread:${helperId} (${status})`;
        }));
        const parent = await bb.sdk.threads.get({ threadId: destination });
        if (destination !== batch.parentId && (parent.archivedAt || parent.deletedAt)) throw new Error("The continuation is unavailable for the helper report.");
        if (!parent.archivedAt && !parent.deletedAt) {
          await kv.set(sending + id, { destination, at: Date.now() });
          try {
            await bb.sdk.threads.send({
              threadId: destination,
              mode: "steer-if-supported",
              input: [{ type: "text", mentions: [], visibility: "agent-only", text: [
                "Your helper batch ended. Read the relevant final outputs once. For code, use the independent review gate before reporting completion.",
                ...lines,
              ].join("\n") }],
            });
          } catch (error) {
            if (rejectedBeforeAcceptance(error)) {
              await kv.delete(sending + id);
              throw error;
            }
            await markUnconfirmed(id, { ...batch, parentId: destination });
            return;
          }
        }
        await kv.set(completed + id, true);
        await deletePending(pending + id);
        await kv.delete(sending + id);
      });
      if (routeDelivery) await routeDelivery(batch.parentId, sendTo);
      else await sendTo(batch.parentId);
    })().finally(() => inFlight.delete(id));
    inFlight.set(id, attempt);
    return attempt;
  }

  const byThread = new Map<string, Set<string>>();
  const indexed = new Map<string, Batch>();
  let revision = 0;
  let hydrated = false;
  function updateIndex(key: string, batch?: Batch) {
    revision++;
    const old = indexed.get(key);
    if (old) {
      for (const id of [old.parentId, ...old.helpers]) {
        const keys = byThread.get(id);
        keys?.delete(key);
        if (!keys?.size) byThread.delete(id);
      }
      indexed.delete(key);
    }
    if (!batch) return;
    indexed.set(key, batch);
    for (const id of [batch.parentId, ...batch.helpers]) {
      const keys = byThread.get(id) ?? new Set<string>();
      keys.add(key);
      byThread.set(id, keys);
    }
  }

  async function deletePending(key: string) {
    await kv.delete(key);
    updateIndex(key);
  }

  // Publish only a complete scan that didn't race a registration or delivery.
  async function hydrate() {
    for (;;) {
      const start = revision;
      const rows = new Map<string, Batch>();
      for (const key of await kv.list(pending)) {
        const batch = storedBatch.safeParse(await kv.get(key));
        if (batch.success) rows.set(key, batch.data);
      }
      if (start !== revision) continue;
      indexed.clear();
      byThread.clear();
      for (const [key, batch] of rows) updateIndex(key, batch);
      hydrated = true;
      return;
    }
  }
  let recovery: Promise<void> | undefined;
  async function scan(changedId?: string) {
    if (!changedId || !hydrated) await (recovery ??= hydrate().finally(() => { recovery = undefined; }));
    const ready = readiness();
    const keys = changedId ? byThread.get(changedId) : indexed.keys();
    for (const key of [...(keys ?? [])]) {
      const batch = indexed.get(key);
      if (batch && (!changedId || batch.helpers.includes(changedId))) {
        await deliver(key.slice(pending.length), batch, ready).catch((error: unknown) => bb.log.warn(`Helper batch delivery: ${String(error)}`));
      }
    }
  }

  const check = ({ thread }: { thread: { id: string } }) => {
    void scan(thread.id).catch((error: unknown) => bb.log.warn(`Helper batch check: ${String(error)}`));
  };
  bb.events.on("thread.idle", check);
  bb.events.on("thread.failed", check);
  bb.events.on("thread.archived", check);
  bb.events.on("thread.deleted", check);
  bb.background.schedule("recover-helper-batches", "*/5 * * * *", scan);

  async function register(parentId: string, ids: readonly string[], round = "initial") {
    const helpers = [...new Set(ids)].sort();
    const batch = storedBatch.safeParse({ parentId, helpers });
    if (!batch.success) throw new PluginCliError("Give two to twelve distinct helper thread IDs.");
    if (!threadId.safeParse(round).success) throw new PluginCliError("Use letters, numbers, hyphens or underscores in a round name.");
    const id = batchId(parentId, helpers, round);
    // A send already running in this process owns its sending marker; wait for it rather than calling it unconfirmed.
    await inFlight.get(id)?.catch(() => undefined);
    if (await kv.get(completed + id)) return { helpers, delivered: true };
    if (await kv.get(unconfirmed + id) || await kv.get(sending + id)) {
      if (!(await kv.get(unconfirmed + id))) await markUnconfirmed(id, { ...batch.data, parentId: markerDestination(await kv.get(sending + id), batch.data.parentId) });
      return { helpers, delivered: false, unconfirmed: true as const };
    }
    const children = await bb.sdk.threads.list({ threadIds: helpers, includeHidden: true, limit: 200 });
    if (children.length !== helpers.length || children.some((child) => child.parentThreadId !== parentId || child.parentNotifications !== "stuck")) {
      throw new PluginCliError("Each helper must be a direct child of this thread with parent notifications set to stuck.");
    }
    // No await between this check and registering the replacement. A switch
    // starting later will wait for the replacement in involves().
    if ([parentId, ...helpers].some((id) => movingRoles(kv).has(id))) {
      throw new PluginCliError("A chat in this batch is switching providers. Retry with its latest thread.");
    }
    // A new round for the same helpers replaces their older waiting rounds, so they don't all report at once later.
    await replacing(() => underParent(parentId, async () => {
      // Save the new round first, so these helpers always belong to a waiting batch.
      await kv.set(pending + id, batch.data);
      updateIndex(pending + id, batch.data);
      for (const name of await kv.list(pending)) {
        const oldId = name.slice(pending.length);
        if (oldId === id) continue;
        const old = storedBatch.safeParse(await kv.get(name));
        if (!old.success || old.data.parentId !== parentId || !old.data.helpers.every((helper) => helpers.includes(helper))) continue;
        await deletePending(name);
        bb.log.info(`Helper batch ${oldId.slice(0, 8)} for ${parentId} replaced by round ${round}.`);
      }
    }));
    await deliver(id, batch.data);
    if (await kv.get(completed + id)) return { helpers, delivered: true };
    if (await kv.get(unconfirmed + id)) return { helpers, delivered: false, unconfirmed: true as const };
    return { helpers, delivered: false };
  }
  /** "delivered", "unconfirmed" (a send may have gone out; look at the parent before sending again), "pending" or "none". */
  async function status(parentId: string, ids: readonly string[], round = "initial") {
    const id = batchId(parentId, [...new Set(ids)].sort(), round);
    if (await kv.get(completed + id)) return "delivered" as const;
    if (await kv.get(unconfirmed + id) || await kv.get(sending + id)) return "unconfirmed" as const;
    return (await kv.get(pending + id)) ? "pending" as const : "none" as const;
  }
  /** Whether a pending batch has any of these threads as its parent or as a helper. Used to refuse a Chief switch that would strand its report. */
  // Membership answers must not read halfway through a round being replaced:
  // wait out replacements, and read again if one started meanwhile.
  async function anyPending(match: (batch: Batch) => boolean) {
    for (;;) {
      await Promise.allSettled(replacements);
      const seen = generation;
      let found = false;
      for (const name of await kv.list(pending)) {
        const batch = storedBatch.safeParse(await kv.get(name));
        if (batch.success && match(batch.data)) { found = true; break; }
      }
      if (seen === generation && !replacements.size) return found;
    }
  }
  async function pendingHelpers() {
    const helpers = new Set<string>();
    for (const name of await kv.list(pending)) {
      const batch = storedBatch.safeParse(await kv.get(name));
      if (batch.success) for (const id of batch.data.helpers) helpers.add(id);
    }
    return helpers;
  }
  async function involves(ids: readonly string[]) {
    const wanted = new Set(ids);
    return anyPending((batch) => wanted.has(batch.parentId) || batch.helpers.some((helper) => wanted.has(helper)));
  }
  async function contains(id: string) {
    return anyPending((batch) => batch.helpers.includes(id));
  }
  /**
   * Read-only: this parent's waiting batch updates, what each still waits on, and which are
   * covered by another waiting batch that names all of their helpers. Nothing is changed.
   */
  async function inventory(parentId: string) {
    const rows: { id: string; helpers: string[]; delivery: "waiting" | "unconfirmed" | "delivered" }[] = [];
    for (const name of await kv.list(pending)) {
      const batch = storedBatch.safeParse(await kv.get(name));
      if (!batch.success || batch.data.parentId !== parentId) continue;
      const id = name.slice(pending.length);
      // Same order as delivery: a completed marker wins, and any send marker means it may already have gone out.
      const delivery = await kv.get(completed + id) ? "delivered"
        : await kv.get(unconfirmed + id) || await kv.get(sending + id) ? "unconfirmed" : "waiting";
      rows.push({ id, helpers: batch.data.helpers, delivery });
    }
    const ids = [...new Set(rows.flatMap((row) => row.helpers))];
    const unarchived = new Set<string>();
    for (let offset = 0; offset < ids.length; offset += 200) {
      const page = await bb.sdk.threads.list({ threadIds: ids.slice(offset, offset + 200), includeHidden: true, limit: 200 });
      for (const thread of page) if (!thread.archivedAt) unarchived.add(thread.id);
    }
    const ready = readiness();
    const waitsOn = new Map<string, string | null>();
    for (const helper of ids) {
      // Like delivery, a missing or archived helper no longer holds its batch.
      if (!unarchived.has(helper)) { waitsOn.set(helper, null); continue; }
      const detail = await bb.sdk.threads.get({ threadId: helper });
      waitsOn.set(helper, detail.status !== "idle" && detail.status !== "error" ? "working"
        : detail.queuedMessageCount > 0 ? "queued message"
        : await needsReviewWork(helper) ? null : await ready(helper) ? null : "review not cleared");
    }
    return rows.map((row) => ({
      id: row.id.slice(0, 12),
      fullId: row.id,
      helpers: row.helpers,
      delivery: row.delivery,
      waitingOn: row.helpers.flatMap((helper) => { const reason = waitsOn.get(helper); return reason ? [{ helper, reason }] : []; }),
      coveredBy: rows.filter((other) => other !== row && row.helpers.every((helper) => other.helpers.includes(helper))).map((other) => other.id.slice(0, 12)),
    }));
  }
  /**
   * Sets aside waiting rows that can no longer add anything: each must belong to this parent, have no
   * delivery marker, and every helper must also be in another unmarked waiting row for the parent that
   * stays, so that row still reports them. The CLI only passes the calling chat as the parent. A legacy row is accepted only if it says it was delivered.
   * Each row is saved under its backup key before it is removed. Ids must be given in full.
   */
  async function remove(parentId: string, ids: readonly string[]) {
    const results: { id: string; removed: boolean; reason?: string; coveredBy?: string[] }[] = [];
    await replacing(() => underParent(parentId, async () => {
      const asked = new Set(ids);
      const rows = new Map<string, Batch>();
      // The stored value as written, so the backup keeps fields the schema doesn't know about.
      const stored = new Map<string, unknown>();
      const marked = new Set<string>();
      for (const name of await kv.list(pending)) {
        const value = await kv.get(name);
        const batch = storedBatch.safeParse(value);
        if (!batch.success || batch.data.parentId !== parentId) continue;
        const id = name.slice(pending.length);
        rows.set(id, batch.data);
        stored.set(id, value);
        if (await kv.get(completed + id) || await kv.get(sending + id) || await kv.get(unconfirmed + id)) marked.add(id);
      }
      for (const id of asked) {
        const refuse = (reason: string) => results.push({ id, removed: false, reason });
        if (!fullId.test(id)) { refuse("give the full 64-character id"); continue; }
        if (await kv.get(removed + id)) { refuse("already set aside"); continue; }
        const batch = rows.get(id);
        if (!batch) {
          const old = await kv.get<{ parentId?: unknown; delivered?: unknown }>(legacy + id);
          if (!old) { refuse("no waiting row for this chat"); continue; }
          if (old.parentId !== parentId || old.delivered !== true) { refuse("legacy row is not a delivered one for this chat"); continue; }
          await kv.set(removed + id, { key: legacy + id, value: old, removedAt: Date.now() });
          await kv.delete(legacy + id);
          results.push({ id, removed: true });
          continue;
        }
        if (marked.has(id)) { refuse("has a delivery marker"); continue; }
        // Only rows that stay and still wait to send can cover: none of the rows asked for counts, whatever happens to it.
        const coveredBy = [...rows].filter(([other, row]) => !asked.has(other) && !marked.has(other) && batch.helpers.every((helper) => row.helpers.includes(helper))).map(([other]) => other);
        if (!coveredBy.length) { refuse("no remaining waiting row covers all its helpers"); continue; }
        await kv.set(removed + id, { key: pending + id, value: stored.get(id), removedAt: Date.now(), coveredBy });
        await deletePending(pending + id);
        bb.log.info(`Helper batch ${id.slice(0, 8)} for ${parentId} set aside; covered by ${coveredBy.map((other) => other.slice(0, 8)).join(", ")}.`);
        results.push({ id, removed: true, coveredBy });
      }
    }));
    return results;
  }

  /** Puts set-aside rows back, unless their key has been written again since. */
  async function restore(parentId: string, ids: readonly string[]) {
    const results: { id: string; restored: boolean; reason?: string }[] = [];
    await replacing(() => underParent(parentId, async () => {
      for (const id of new Set(ids)) {
        const saved = await kv.get<{ key?: unknown; value?: { parentId?: unknown } }>(removed + id);
        if (!saved || (saved.key !== pending + id && saved.key !== legacy + id) || saved.value?.parentId !== parentId) {
          results.push({ id, restored: false, reason: "nothing set aside for this chat under that id" });
          continue;
        }
        if (await kv.get(saved.key)) { results.push({ id, restored: false, reason: "the row exists again" }); continue; }
        await kv.set(saved.key, saved.value);
        if (saved.key.startsWith(pending)) updateIndex(saved.key, storedBatch.safeParse(saved.value).data);
        await kv.delete(removed + id);
        results.push({ id, restored: true });
      }
    }));
    // A restored waiting row is picked up by the next regular check, like any other.
    return results;
  }
  return Object.assign(register, { scan, contains, involves, pendingHelpers, status, inventory, remove, restore });
}
