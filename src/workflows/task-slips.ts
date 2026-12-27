import type { DatabaseSync } from "node:sqlite";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import { openSlip, type OpenSlip, type SlipRef, type TaskSlip } from "./task-slips-contract";

// Both node:sqlite DatabaseSync and bb.storage.database() support this subset.
export interface SlipDeps {
  db: DatabaseSync | ReturnType<BbPluginApi["storage"]["database"]>;
  // Bind to the authenticated BB request, never to command options.
  callerThreadId(): string;
  // Optional equivalence check for linked role-switch chains (defaults to strict equality).
  sameActor?: (actual: string, expected: string) => boolean;
  onStateChange?: () => void;
  now?: () => number;
}
const schema = `
CREATE TABLE IF NOT EXISTS task_slips (
  id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, owner_thread TEXT NOT NULL,
  worker_thread TEXT, role TEXT NOT NULL, kind TEXT NOT NULL, user_words TEXT NOT NULL,
  outcome TEXT NOT NULL, checks TEXT NOT NULL CHECK(json_valid(checks)),
  state TEXT NOT NULL CHECK(state IN ('open','working','gating','reviewing','blocked','done','cancelled')),
  blocked_reason TEXT, rounds INTEGER NOT NULL DEFAULT 0,
  max_rounds INTEGER NOT NULL DEFAULT 3 CHECK(max_rounds BETWEEN 1 AND 5),
  turns INTEGER NOT NULL DEFAULT 0, max_turns INTEGER NOT NULL DEFAULT 20 CHECK(max_turns BETWEEN 1 AND 200),
  deadline INTEGER NOT NULL, last_failure TEXT, version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS task_slips_one_live_worker ON task_slips(worker_thread)
  WHERE worker_thread IS NOT NULL AND state NOT IN ('done','cancelled');
CREATE TABLE IF NOT EXISTS pending_slip_notices (
  slip_id TEXT PRIMARY KEY REFERENCES task_slips(id), version INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS task_slip_events (
  slip_id TEXT NOT NULL REFERENCES task_slips(id), version INTEGER NOT NULL,
  at INTEGER NOT NULL, actor TEXT NOT NULL, event TEXT NOT NULL, detail TEXT,
  PRIMARY KEY(slip_id, version)
) STRICT;
CREATE TABLE IF NOT EXISTS task_slip_gate_failures (
  slip_id TEXT PRIMARY KEY, count INTEGER NOT NULL
) STRICT;`;
// Failed gates in a row. Kept outside task_slips so older builds still read every slip after Undo.
const maxGateFailures = 5;
const select = `SELECT id, request_key requestKey, owner_thread ownerThread, worker_thread workerThread,
  role, kind, user_words userWords, outcome, checks, state, blocked_reason blockedReason,
  rounds, max_rounds maxRounds, turns, max_turns maxTurns, deadline, last_failure lastFailure,
  version, created_at createdAt, updated_at updatedAt FROM task_slips`;
const live = "state NOT IN ('done','cancelled')";
function decode(row: unknown): TaskSlip {
  const data = row as Omit<TaskSlip, "checks"> & { checks: string };
  return { ...data, checks: JSON.parse(data.checks) };
}
function required(s: string) {
  if (!s?.trim() || s !== s.trim()) throw Error("Expected a nonempty identifier or reason.");
  return s;
}
type BindOptions = { role?: string; kind?: TaskSlip["kind"]; deadline?: number };
type ResumeOptions = { worker?: string; role?: string; kind?: TaskSlip["kind"] };
type Change =
  | { event: "start"; worker: string; role?: string; kind?: TaskSlip["kind"]; deadline?: number }
  | { event: "complete" | "resubmit" | "cancel" | "turn" | "gate_passed" | "gate_interrupted" | "direct_review" | "landing_conflict" | "passed" }
  | { event: "finish" | "finish_reviewed"; proof: string }
  | { event: "resume"; deadline: number; worker?: string; role?: string; kind?: TaskSlip["kind"] }
  | { event: "gate_failed" | "findings"; digest: string }
  | { event: "block"; reason: string };
export function createTaskSlips({ db, callerThreadId, sameActor, onStateChange, now = Date.now }: SlipDeps) {
  db.exec(schema);
  const same = sameActor ?? ((actual: string, expected: string) => actual === expected);
  function transaction<T>(fn: () => T): T {
    // May already be inside the host's decision/review transaction.
    db.exec("SAVEPOINT slip_change");
    try {
      const value = fn();
      db.exec("RELEASE slip_change");
      return value;
    } catch (error) {
      db.exec("ROLLBACK TO slip_change; RELEASE slip_change");
      throw error;
    }
  }
  function get(id: string) {
    const row = db.prepare(select + " WHERE id=?").get(id);
    if (!row) throw Error("Unknown slip.");
    return decode(row);
  }
  function byRequestKey(requestKey: string) {
    const row = db.prepare(select + " WHERE request_key=?").get(required(requestKey));
    return row ? decode(row) : null;
  }
  function forWorker(worker: string | readonly string[]) {
    const ids = [...new Set((Array.isArray(worker) ? worker : [worker]).map(required))];
    if (!ids.length) return null;
    const placeholders = ids.map(() => "?").join(",");
    const row = db.prepare(select + ` WHERE worker_thread IN (${placeholders}) AND ` + live).get(...ids);
    return row ? decode(row) : null;
  }
  function log(s: TaskSlip, actor: string, event: string, detail: string | null = null) {
    db.prepare("INSERT INTO task_slip_events VALUES(?,?,?,?,?,?)")
      .run(s.id, s.version, s.updatedAt, actor, event, detail);
    return s;
  }
  const park = "Park it and tell the owner what waiting costs.";
  function rejections(worker: string) {
    const row = db.prepare(`WITH history AS (
      SELECT e.rowid seq, e.event FROM task_slip_events e JOIN task_slips s ON s.id=e.slip_id
      WHERE s.worker_thread=? AND s.kind='code')
      SELECT count(*) n FROM history WHERE event='findings'
      AND seq > coalesce((SELECT max(seq) FROM history WHERE event='passed'), 0)`).get(worker) as { n: number };
    return row.n;
  }
  function limitAdvice(s: TaskSlip) {
    if (s.kind !== "code" || !s.workerThread) return "Ask the coordinator to reassess the work.";
    return rejections(s.workerThread) >= 4 ? park : "Cut to the smallest useful version for one last review, or park it and tell the owner what waiting costs.";
  }
  function insert(input: OpenSlip, owner: string) {
    const s = openSlip.parse(input.kind === "code" && Number.isSafeInteger(input.maxRounds) && input.maxRounds! > 5
      ? { ...input, maxRounds: 3 } : input);
    const existing = db.prepare(select + " WHERE request_key=?").get(s.requestKey);
    if (s.kind === "code" && (!existing || decode(existing).maxRounds !== s.maxRounds)) s.maxRounds = Math.min(3, s.maxRounds);
    if (existing) {
      const old = decode(existing);
      if (!same(owner, old.ownerThread) || old.role !== s.role || old.kind !== s.kind ||
        old.userWords !== s.userWords || old.outcome !== s.outcome || JSON.stringify(old.checks) !== JSON.stringify(s.checks) ||
        old.maxRounds !== s.maxRounds || old.maxTurns !== s.maxTurns || old.deadline !== s.deadline)
        throw Error("Request key already in use.");
      return old;
    }
    const at = now(), id = randomUUID();
    if (s.deadline <= at) throw Error("A future deadline is required.");
    db.prepare(`INSERT INTO task_slips(id, request_key, owner_thread, role, kind, user_words,
      outcome, checks, state, max_rounds, max_turns, deadline, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,'open',?,?,?,?,?)`)
      .run(id, s.requestKey, required(owner), s.role, s.kind, s.userWords, s.outcome,
        JSON.stringify(s.checks), s.maxRounds, s.maxTurns, s.deadline, at, at);
    return log(get(id), owner, "open");
  }
  // A gate belongs to one in-process attempt. Counted turns keep it alive.
  const gates = new Map<string, AbortController>();
  function move(ref: SlipRef, change: Change): TaskSlip {
    const result = transaction(() => {
      const s = get(ref.id), at = now();
      if (s.version !== ref.version) throw Error("Stale slip version.");
      if ((s.state === "done" && change.event !== "landing_conflict") || s.state === "cancelled") throw Error("Final slip.");
      const unbound = !s.workerThread;
      const previousState = s.state;
      const { event } = change;
      let actor = "system", detail: string | null = null;
      if (event === "start" || event === "resume" || event === "cancel" || event === "complete" || event === "resubmit" || event === "finish" || event === "finish_reviewed") {
        actor = required(callerThreadId());
        const expected = event === "complete" || event === "resubmit" ? s.workerThread : s.ownerThread;
        if (!expected || !same(actor, expected)) throw Error("Wrong caller.");
      }
      function expectState(state: TaskSlip["state"]) {
        if (s.state !== state) throw Error("Invalid slip transition.");
      }
      function block(reason: string) {
        s.state = "blocked";
        s.blockedReason = reason;
      }
      if (s.state === "blocked" && event !== "resume" && event !== "cancel") throw Error("Blocked slip.");
      switch (change.event) {
        case "start":
          expectState("open");
          if (change.kind && change.kind !== s.kind) {
            if (s.kind !== "plain") throw Error("Cannot change the kind of a reviewed slip.");
            s.kind = change.kind;
          }
          if (change.role) s.role = required(change.role);
          if (change.deadline !== undefined) {
            if (!Number.isSafeInteger(change.deadline) || change.deadline <= at) throw Error("A future deadline is required.");
            s.deadline = change.deadline;
          }
          s.workerThread = required(change.worker);
          s.state = "working";
          break;
        case "complete": expectState("working"); s.state = "gating"; break;
        case "gate_passed": expectState("gating"); s.state = "reviewing"; break;
        case "gate_interrupted": expectState("gating"); s.state = "working"; break;
        case "resubmit": expectState("reviewing"); s.state = "gating"; break;
        case "direct_review": expectState("working"); s.state = "reviewing"; break;
        case "landing_conflict": expectState("done"); s.state = "working"; break;
        case "passed": expectState("reviewing"); s.state = "done"; break;
        case "finish":
        case "finish_reviewed":
          expectState("working");
          if (!s.workerThread) throw Error("No worker.");
          if (change.event === "finish" && s.kind !== "plain") {
            throw Error("Reviewed slips require independent review before finishing.");
          }
          detail = required(change.proof);
          s.state = "done";
          break;
        case "gate_failed": {
          expectState("gating");
          detail = required(change.digest);
          const { count } = db.prepare(`INSERT INTO task_slip_gate_failures VALUES(?,1)
            ON CONFLICT(slip_id) DO UPDATE SET count=count+1 RETURNING count`).get(s.id) as { count: number };
          if (count >= maxGateFailures) block("gate retry limit");
          else s.state = "working";
          break;
        }
        case "findings":
          expectState("reviewing");
          detail = required(change.digest);
          s.rounds++;
          if (detail === s.lastFailure) block("same failure twice");
          else if (s.rounds >= s.maxRounds) block("round limit");
          else s.state = "working";
          s.lastFailure = detail;
          break;
        case "block": block(required(change.reason)); break;
        case "turn":
          if (!s.workerThread) throw Error("No worker.");
          if (s.turns >= s.maxTurns) block("turn limit");
          else s.turns++;
          break;
        case "cancel": s.state = "cancelled"; s.blockedReason = null; break;
        case "resume":
          expectState("blocked");
          if (s.rounds >= s.maxRounds) throw Error("Review round limit reached. " + limitAdvice(s));
          if (!Number.isSafeInteger(change.deadline) || change.deadline <= at || change.deadline === s.deadline)
            throw Error("Choose a new future deadline.");
          if (s.workerThread) {
            if (change.worker && !same(change.worker, s.workerThread)) throw Error("Slip already has an assigned worker.");
            if (change.kind && change.kind !== s.kind) throw Error("Cannot change the kind of a bound slip.");
            if (change.role && change.role !== s.role) throw Error("Cannot change the role of a bound slip.");
          } else {
            if (!change.worker) throw Error("Assign or reconcile a worker before resuming an unassigned slip.");
            if (change.kind && change.kind !== s.kind) {
              if (s.kind !== "plain") throw Error("Cannot change the kind of a reviewed slip.");
              s.kind = change.kind;
            }
            if (change.role) s.role = required(change.role);
            s.workerThread = required(change.worker);
            detail = `worker:${s.workerThread}`;
          }
          s.deadline = change.deadline;
          s.turns = 0;
          s.lastFailure = s.blockedReason = null;
          s.state = "working";
          break;
      }
      if (unbound && s.workerThread && s.kind === "code") {
        const prior = rejections(s.workerThread);
        if (prior >= 4) throw Error(park);
        s.maxRounds = Math.min(3, s.maxRounds);
        s.rounds = Math.min(prior, s.maxRounds - 1);
      }
      if (event === "resume" || s.state === "reviewing" || s.state === "done" || s.state === "cancelled")
        db.prepare("DELETE FROM task_slip_gate_failures WHERE slip_id=?").run(s.id);
      db.prepare(`UPDATE task_slips SET state=?, worker_thread=?, role=?, kind=?, blocked_reason=?, max_rounds=?, rounds=?, turns=?,
        deadline=?, last_failure=?, version=version+1, updated_at=? WHERE id=?`)
        .run(s.state, s.workerThread, s.role, s.kind, s.blockedReason, s.maxRounds, s.rounds, s.turns, s.deadline, s.lastFailure, at, s.id);
      const updated = get(s.id);
      if (s.state !== previousState) {
        if (s.state === "blocked") {
          db.prepare("INSERT OR REPLACE INTO pending_slip_notices VALUES (?,?)").run(s.id, updated.version);
        } else if (previousState === "blocked") {
          db.prepare("DELETE FROM pending_slip_notices WHERE slip_id=?").run(s.id);
        }
        onStateChange?.();
      }
      return log(updated, actor, event === "finish_reviewed" ? "finish" : event, s.blockedReason ?? detail);
    });
    if (result.state !== "gating") {
      const gate = gates.get(result.id);
      gates.delete(result.id);
      gate?.abort();
    }
    return result;
  }
  function list(openOnly = false) {
    return db.prepare(select + (openOnly ? " WHERE " + live : "") + " ORDER BY created_at,id").all().map(decode);
  }
  function rebindOwner(from: string, to: string): string[] {
    const src = required(from), dst = required(to);
    if (src === dst) return [];
    return transaction(() => {
      const rows = db.prepare(`SELECT id FROM task_slips WHERE owner_thread=? AND ${live}`).all(src) as { id: string }[];
      if (!rows.length) return [];
      const at = now();
      db.prepare(`UPDATE task_slips SET owner_thread=?, updated_at=? WHERE owner_thread=? AND ${live}`).run(dst, at, src);
      return rows.map((row) => row.id);
    });
  }
  function returnOwner(ids: readonly string[], to: string): void {
    const dst = required(to);
    if (!ids.length) return;
    transaction(() => {
      const at = now();
      const stmt = db.prepare("UPDATE task_slips SET owner_thread=?, updated_at=? WHERE id=?");
      for (const id of ids) stmt.run(dst, at, required(id));
    });
  }
  function workerChange(worker: string | readonly string[], change: Change) {
    return transaction(() => {
      const slip = forWorker(worker);
      return !slip || slip.state === "blocked" ? slip : move(slip, change);
    });
  }
  return {
    limitAdvice, get, byRequestKey, list, forWorker, rebindOwner, returnOwner,
    pendingNotices: () => db.prepare(select + ` WHERE state='blocked' AND (id, version) IN
      (SELECT slip_id, version FROM pending_slip_notices)`).all().map(decode),
    noticePending: ({ id, version }: SlipRef) =>
      !!db.prepare("SELECT 1 FROM pending_slip_notices WHERE slip_id=? AND version=?").get(id, version),
    noticeDelivered: ({ id, version }: SlipRef) =>
      db.prepare("DELETE FROM pending_slip_notices WHERE slip_id=? AND version=?").run(id, version),
    events: (id: string) => db.prepare("SELECT * FROM task_slip_events WHERE slip_id=? ORDER BY version").all(id),
    open: (input: OpenSlip) => transaction(() => insert(input, callerThreadId())),
    start: (ref: SlipRef, worker: string, options?: BindOptions) => move(ref, { event: "start", worker, ...options }),
    complete: (ref: SlipRef) => move(ref, { event: "complete" }),
    /** Only through reviews.reopen(), which checks that the review ended without a verdict. */
    resubmit: (ref: SlipRef) => move(ref, { event: "resubmit" }),
    /** True from a resubmit until a gate passes: no cached pass, old packet or replacement reviewer may stand in for it. */
    needsGate: (id: string) => (db.prepare("SELECT event FROM task_slip_events WHERE slip_id=? AND event IN ('resubmit','gate_passed') ORDER BY version DESC LIMIT 1")
      .get(id) as { event: string } | undefined)?.event === "resubmit",
    finish: (ref: SlipRef, proof: string) => move(ref, { event: "finish", proof }),
    // Trusted server path only after verifying passed independent review and required verification receipts.
    finishReviewed: (ref: SlipRef, proof: string) => move(ref, { event: "finish_reviewed", proof }),
    resume: (ref: SlipRef, deadline: number, options?: ResumeOptions) => move(ref, { event: "resume", deadline, ...options }),
    cancel: (ref: SlipRef) => move(ref, { event: "cancel" }),
    // Trusted event handlers only. Do not expose these as CLI actions.
    reopenConflict(id: string, worker: string) {
      const slip = get(id);
      if (slip.kind !== "code" || slip.workerThread !== worker || slip.state !== "done" || forWorker(worker)) return false;
      return move(slip, { event: "landing_conflict" }).state === "working";
    },
    gateResult: (ref: SlipRef, failure: string | null) => move(ref,
      failure === null ? { event: "gate_passed" } : { event: "gate_failed", digest: failure }),
    gateSignal(id: string) {
      const gate = gates.get(id) ?? new AbortController();
      gates.set(id, gate);
      return gate.signal;
    },
    // Refs only, so a slip that can't be decoded doesn't hide the others.
    gating: () => db.prepare("SELECT id, version FROM task_slips WHERE state='gating'").all() as SlipRef[],
    /** The gate ended without a result. Back to the worker, with no failed gate or round counted. */
    gateInterrupted: (ref: SlipRef) => move(ref, { event: "gate_interrupted" }),
    directReview: (ref: SlipRef) => move(ref, { event: "direct_review" }),
    reviewResult: (ref: SlipRef, failure: string | null) => move(ref,
      failure === null ? { event: "passed" } : { event: "findings", digest: failure }),
    recordTurn: (worker: string | readonly string[]) => workerChange(worker, { event: "turn" }),
    blockForWorker: (worker: string | readonly string[], reason: string) => workerChange(worker, { event: "block", reason }),
  };
}
