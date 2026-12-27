import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { hasActiveAgents } from "../activity/running-progress";
import { withRoleHandoff } from "../bots/role-handoff";
import { latestRoleSegment, roleChainIds } from "../bots/role-switch";
import { rejectedBeforeAcceptance } from "../routing/send-outcome";
import { batchLandingStatus, type ReviewPipeline } from "./review-pipeline";
import type { createTaskSlips } from "./task-slips";
import type { TaskSlip } from "./task-slips-contract";

type Row = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];
const CHECKS = 45;
/** A notice that waited this many more checks for the owner's lock goes out without it. */
const LOCK_CHECKS = 10;
/** One quiet spell of a job. Activity starts a new one, so a send that ends late only touches its own. */
type Spell = { checks: number; told: boolean };
/** Waits ten seconds at most. Late work still finishes, but nobody waits for it. */
const limit = (work: Promise<unknown>) => Promise.race([work, new Promise((resolve) => setTimeout(resolve, 10_000))]);
const gone = (row: Row) => row.archivedAt != null || row.deletedAt != null;
/** A turn held by an unanswered prompt or a lost machine is not running. Background agents work on beside a held or finished turn. */
const running = (row: Row) => !gone(row) && row.runtime.displayStatus !== "waiting-for-host"
  && (hasActiveAgents(row) || (row.status === "active" && row.runtime.displayStatus === "active" && !row.hasPendingInteraction));

/** Tells a job's owner once when 45 checks in a row saw nothing running for it. It counts checks, not time, and never guesses the reason. */
export function createQuietJobs(bb: BbPluginApi, { slips, reviews }: {
  slips: ReturnType<typeof createTaskSlips>;
  reviews: Pick<ReviewPipeline, "get">;
}) {
  const { kv } = bb.storage;
  /** Only in memory, so a reload starts again. */
  const spells = new Map<string, Spell>();
  const busy = new Set<string>();
  /** Notices to send, by the owner's lock they need. A check that ends late leaves its notice here for the next sweep. */
  const due = new Map<string, (() => Promise<void>)[]>();
  let sweeping = false;

  const isDue = (spell: Spell) => !spell.told && spell.checks >= CHECKS;
  const warn = (id: string) => (error: unknown) => bb.log.warn(`Quiet check for ${id}: ${String(error)}`);

  /** The job as it is now, or nothing if it is done, cancelled, blocked or landing. */
  async function eligible(id: string) {
    const now = () => slips.list(true).find((slip) => slip.id === id && slip.state !== "blocked");
    const worker = now()?.workerThread;
    return worker && await batchLandingStatus(bb, worker) === "landing in progress" ? undefined : now();
  }

  /** The worker, its reviewer and every chat below them, stopping early once one is running. */
  async function chatsFor(ids: string[]) {
    const rows = ids.length ? await bb.sdk.threads.list({ threadIds: ids, includeHidden: true, limit: 200 }) : [];
    // BB deletes a chat together with everything below it, so no live helper sits under a deleted one.
    const seen = new Set(ids);
    for (const parentThreadId of seen) {
      if (rows.some(running)) break;
      for (let offset = 0, page = 200; page === 200 && !rows.some(running); offset += 200) {
        const children = await bb.sdk.threads.list({ parentThreadId, includeHidden: true, limit: 200, offset });
        page = children.length;
        for (const child of children) if (!seen.has(child.id)) { seen.add(child.id); rows.push(child); }
      }
    }
    return rows;
  }

  async function tell({ id, ownerThread }: TaskSlip, worker: Row | undefined) {
    const threadId = await latestRoleSegment(kv, ownerThread), slip = await eligible(id), spell = spells.get(id);
    if (!slip || !spell || !isDue(spell)) return;
    const state = !slip.workerThread ? "no worker yet" : !worker ? "worker missing" : gone(worker) ? "worker archived"
      : `worker ${worker.hasPendingInteraction ? "waiting on a prompt" : worker.runtime.displayStatus}`;
    const text = `Job "${slip.outcome.slice(0, 100)}" (${slip.role}, ${slip.workerThread ? `@thread:${slip.workerThread}, ` : ""}slip ${slip.id}): nothing was running in the last ${CHECKS} checks. `
      + `Last known state: job ${slip.state}, ${state}. Check it, then answer, restart, finish or cancel it. You will hear again only if it runs and goes quiet again.`;
    spell.told = true;
    await bb.sdk.threads.send({ threadId, mode: "steer-if-supported", input: [{ type: "text", visibility: "agent-only", mentions: [], text }] }).catch((error: unknown) => {
      // Any other failure may still have been delivered, so only a clear refusal is tried again.
      if (rejectedBeforeAcceptance(error)) Object.assign(spell, { checks: CHECKS, told: false });
      throw error;
    });
  }

  /** Looks everything up, then counts in one step. Once a notice is due, adds it to the others that need the same lock. */
  async function check(slip: TaskSlip) {
    const { id } = slip;
    const workerId = slip.workerThread && await latestRoleSegment(kv, slip.workerThread);
    const reviewer = slip.workerThread && (await reviews.get(slip.workerThread))?.reviewer;
    const rows = await chatsFor([workerId, reviewer].filter((id): id is string => !!id));
    const [root = slip.ownerThread] = await roleChainIds(kv, slip.ownerThread);
    // Last, since the job may have been blocked or queued to land meanwhile. Activity always counts, quiet only when eligible.
    const counted = await eligible(id), active = rows.some(running);
    const spell = !active && spells.get(id) || { checks: 0, told: false };
    spells.set(id, spell);
    if (active || !counted) return;
    spell.checks++;
    if (!isDue(spell)) return;
    const notice = () => tell(slip, rows.find((row) => row.id === workerId)).catch(warn(id));
    if (spell.checks >= CHECKS + LOCK_CHECKS) void notice();
    else due.set(root, [...due.get(root) ?? [], notice]);
  }

  /** Runs one job's check, unless its last one is still going. A failure never reaches the others. */
  async function run(id: string, work: () => Promise<unknown>) {
    if (busy.has(id)) return;
    busy.add(id);
    await work().catch(warn(id)).finally(() => busy.delete(id));
  }

  return async function sweep() {
    if (sweeping) return;
    sweeping = true;
    try {
      // Jobs are checked together, then owners are told together, so slow ones never add up.
      await limit(Promise.all(slips.list(true).map((slip) => run(slip.id, () => check(slip)))));
      // All of an owner's notices share one hold of their lock. Others need it too, so the hold is limited as well.
      const ready = [...due];
      due.clear();
      await limit(Promise.all(ready.map(([root, tells]) => withRoleHandoff(bb, root, () => limit(Promise.all(tells.map((tell) => tell())))))));
    } finally { sweeping = false; }
  };
}
