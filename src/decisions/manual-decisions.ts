import { isSystemNotice } from "./live-asks";
import { movingRoles } from "../bots/role-handoff";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  chiefRateLimitPrompt,
  manualDecision,
  manualDecisionAnswer,
  manualDecisionRequest,
  type ManualDecision,
  type ManualDecisionAnswerResult,
  type ManualDecisionRequest,
} from "./manual-decisions-contract";
import { rejectedBeforeAcceptance } from "../routing/send-outcome";
import type { createAutonomyEngine } from "./autonomy-policy";

export { manualDecisionsContract } from "./manual-decisions-contract";

const rowSchema = z.object({
  id: z.string(), threadId: z.string(), key: z.string(), question: z.string(),
  choices: z.string().nullable(), createdAt: z.number(), state: z.enum(["open", "sending", "answered"]),
});
type Row = z.infer<typeof rowSchema>;

/** Answered keys stay closed. Unanswered turn-scoped questions release their key on expiry. */
export function createManualDecisions(bb: BbPluginApi) {
  const db = bb.storage.database();
  db.exec(`CREATE TABLE IF NOT EXISTS manual_decisions (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, decision_key TEXT NOT NULL,
    question TEXT NOT NULL, choices TEXT, created_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open', 'sending', 'answered')),
    UNIQUE (thread_id, decision_key)
  )`);
  // Existing quiet notices are persisted and won't be reissued by the notifier.
  db.prepare(`UPDATE manual_decisions SET question = ?, choices = ?
    WHERE state = 'open' AND decision_key GLOB 'rate-limit-chief:*' AND choices = ?`)
    .run(chiefRateLimitPrompt.question, JSON.stringify(chiefRateLimitPrompt.choices),
      JSON.stringify(["Wait for normal retry", "Switch harness (name it)"]));
  const columns = "id, thread_id AS threadId, decision_key AS key, question, choices, created_at AS createdAt, state";
  const byId = db.prepare(`SELECT ${columns} FROM manual_decisions WHERE id = ?`);
  const byKey = db.prepare(`SELECT ${columns} FROM manual_decisions WHERE thread_id = ? AND decision_key = ?`);
  const listOpen = db.prepare(`SELECT ${columns} FROM manual_decisions WHERE state != 'answered' ORDER BY created_at, id`);
  const insert = db.prepare("INSERT OR IGNORE INTO manual_decisions VALUES (?, ?, ?, ?, ?, ?, 'open')");
  const claim = db.prepare("UPDATE manual_decisions SET state = 'sending' WHERE id = ? AND state = 'open'");
  const finish = db.prepare("UPDATE manual_decisions SET state = 'answered' WHERE id = ? AND state = 'sending'");
  const dismissNotice = db.prepare("UPDATE manual_decisions SET state = 'answered' WHERE id = ? AND state = 'open'");
  const release = db.prepare("UPDATE manual_decisions SET state = 'open' WHERE id = ? AND state = 'sending'");
  const closeThread = db.prepare("UPDATE manual_decisions SET state = 'answered' WHERE thread_id = ? AND state != 'answered'");
  const openOn = db.prepare("SELECT id, decision_key AS key, created_at AS createdAt FROM manual_decisions WHERE thread_id = ? AND state = 'open'");
  // Retain the old ID as a closed record so a delayed click cannot answer a re-ask.
  const expire = db.prepare("UPDATE manual_decisions SET state = 'answered', decision_key = 'expired:' || id WHERE id = ? AND state = 'open'");
  const moveOne = db.prepare("UPDATE OR IGNORE manual_decisions SET thread_id = ? WHERE id = ? AND state = 'open'");
  const waitingOn = db.prepare("SELECT thread_id AS threadId FROM manual_decisions WHERE id = ? AND state != 'answered'");
  const activeAnswers = new Set<string>();
  const invalidate = () => bb.rpc.experimental_invalidate(["manual-decisions"]);
  const read = (value: unknown) => value === undefined ? null : rowSchema.parse(value);

  function toDecision(row: Row): ManualDecision {
    if (row.state === "answered") throw new Error("An answered decision cannot be listed as open");
    const { choices, ...fields } = row;
    return manualDecision.parse({
      ...fields,
      ...(choices === null ? {} : { choices: JSON.parse(choices) }),
      state: row.state === "sending" && !activeAnswers.has(row.id) ? "uncertain" : row.state,
    });
  }

  function onClosedThread({ thread }: { thread: { id: string } }) {
    if (closeThread.run(thread.id).changes) invalidate();
  }
  bb.events.on("thread.archived", onClosedThread);
  bb.events.on("thread.deleted", onClosedThread);

  function expireBefore(threadId: string, cutoff: number) {
    const rows = openOn.all(threadId) as { id: string; key: string; createdAt: number }[];
    let changed = false;
    for (const row of rows) {
      if (row.createdAt < cutoff && !isSystemNotice(row.key) && expire.run(row.id).changes) changed = true;
    }
    if (changed) invalidate();
  }
  for (const event of ["thread.idle", "thread.failed"] as const) {
    bb.events.on(event, ({ thread }) => expireBefore(thread.id, (thread.updatedAt || Date.now()) + 1));
  }

  function enqueue(input: ManualDecisionRequest) {
    const request = manualDecisionRequest.parse(input);
    // An archive closes this chat's questions. Do not admit a new question
    // between the switch's open-decision check and that archive.
    if (movingRoles(bb.storage.kv).has(request.threadId)) throw new Error("This chat is switching providers. Ask again in the latest chat.");
    const choices = request.choices ? JSON.stringify(request.choices) : null;
    const inserted = insert.run(randomUUID(), request.threadId, request.key, request.question, choices, Date.now()).changes > 0;
    const row = read(byKey.get(request.threadId, request.key));
    if (!row) throw new Error("Could not save manual decision");
    if (inserted) {
      invalidate();
      return { status: "created" as const, decision: toDecision(row) };
    }
    if (row.state === "answered") return { status: "closed" as const, id: row.id };
    if (row.question !== request.question || row.choices !== choices) return { status: "conflict" as const, decision: toDecision(row) };
    return { status: "existing" as const, decision: toDecision(row) };
  }

  async function enqueueWithAutonomy(input: ManualDecisionRequest, engine: Pick<ReturnType<typeof createAutonomyEngine>, "handleTeamAsk">) {
    // Repair a missed lifecycle event (for example, BB restarted between turns).
    const previous = read(byKey.get(input.threadId, input.key));
    if (previous?.state === "open") {
      const [thread] = await bb.sdk.threads.list({ threadIds: [input.threadId], includeHidden: true, limit: 1 });
      if (thread?.id === input.threadId && thread.status === "active") expireBefore(thread.id, thread.statusChangedAt);
    }
    const result = enqueue(input);
    if (result.status !== "created") return result;
    const { decision } = result;
    const handled = await engine.handleTeamAsk({ ...input, category: "presentation" }, async text => {
      if (!claim.run(decision.id).changes) throw new Error("Decision already claimed");
      const status = await deliver(decision.id, decision.threadId,
        `BB chose a presentation format for request ${decision.key}.\nQuestion: ${decision.question}\nAnswer: ${text}`,
        () => {});
      if (status !== "sent" && status !== "queued") throw new Error("Delivery unconfirmed");
    });
    return handled.status === "approved" ? { status: "closed" as const, id: decision.id } : result;
  }

  /** Open question ids on a chat, oldest first. */
  function openIds(threadId: string): string[] {
    return (openOn.all(threadId) as { id: string }[]).map(({ id }) => id);
  }
  /**
   * Moves exactly these open questions, and their bot-choice offers, to a chat. Rows being
   * sent stay put; a key the destination already uses stays where it is. Idempotent.
   */
  function moveIds(ids: readonly string[], to: string): string[] {
    const moved = db.transaction(() => ids.filter((id) => moveOne.run(to, id).changes > 0))();
    if (moved.length) invalidate();
    return moved;
  }
  /**
   * Moves a chat's open questions to the chat that continues it, so answers reach the one that is working.
   */
  function moveThread(from: string, to: string): string[] {
    const moved = moveIds(openIds(from), to);
    return moved;
  }
  /** The ids still waiting for an answer (open or being sent) on a chat other than this one. */
  function elsewhere(ids: readonly string[], threadId: string): string[] {
    return ids.filter((id) => {
      const row = waitingOn.get(id) as { threadId: string } | undefined;
      return row !== undefined && row.threadId !== threadId;
    });
  }
  /** Puts exactly these questions back on a chat, for a switch that rolled back. */
  function returnQuestions(ids: readonly string[], to: string) {
    return moveIds(ids, to).length;
  }

  // Called after the slip table is initialized and on each slip state change.
  function pruneSlipNotices() {
    const closed = db.prepare(`UPDATE manual_decisions SET state = 'answered'
      WHERE state != 'answered' AND decision_key GLOB 'slip-blocked:*'
      AND NOT EXISTS (
        SELECT 1 FROM task_slips WHERE state = 'blocked'
        AND decision_key = 'slip-blocked:' || id || ':' || version
      )`).run();
    if (closed.changes) invalidate();
  }

  function list() {
    return { decisions: listOpen.all().map((row) => toDecision(rowSchema.parse(row))) };
  }

  function markHandled({ id }: { id: string }) {
    const row = read(byId.get(id));
    if (!row || activeAnswers.has(id)) return { closed: false };
    const closed = row.state === "open" && isSystemNotice(row.key)
      ? dismissNotice.run(id).changes > 0
      : finish.run(id).changes > 0;
    if (closed) invalidate();
    return { closed };
  }

  async function answer(input: z.infer<typeof manualDecisionAnswer>): Promise<ManualDecisionAnswerResult> {
    const { id, answer: text, requestChoices } = manualDecisionAnswer.parse(input);
    if (!claim.run(id).changes) {
      const row = read(byId.get(id));
      if (!row) return { status: "not_found" };
      if (row.key === `expired:${id}`) return { status: "expired" };
      return { status: row.state === "answered" ? "already_answered" : "in_progress" };
    }
    const row = read(byId.get(id));
    if (!row) throw new Error("Manual decision disappeared while sending");
    const status = await deliver(id, row.threadId, requestChoices ? clarificationMessage(row, text) : answerMessage(row, text, Date.now()));
    if (status === "delivery_failed") return { status, message: "Could not deliver the answer. Please try again." };
    return { status: status === "in_progress" ? status : "answered" };
  }

  async function deliver(id: string, threadId: string, text: string, onBotAnswer?: (delivery: "sent" | "queued") => void): Promise<"sent" | "queued" | "delivery_failed" | "in_progress"> {
    activeAnswers.add(id);
    invalidate();
    try {
      let result;
      try {
        result = await bb.sdk.threads.send({
          threadId, mode: "steer-if-supported",
          input: [{ type: "text", text, mentions: [], ...(onBotAnswer && { visibility: "agent-only" as const }) }],
        });
      } catch (error) {
        if (!rejectedBeforeAcceptance(error)) {
          bb.log.warn(`Manual decision answer ${id} delivery unconfirmed`);
          return "in_progress";
        }
        release.run(id);
        bb.log.warn(`Could not deliver manual decision answer ${id}`);
        return "delivery_failed";
      }
      const delivery = result.delivery;
      db.transaction(() => {
        if (finish.run(id).changes) onBotAnswer?.(delivery);
      })();
      return delivery;
    } finally {
      activeAnswers.delete(id);
      invalidate();
    }
  }

  return { enqueue, enqueueWithAutonomy, pruneSlipNotices, list, answer, openIds, moveIds, elsewhere, moveThread, returnQuestions, handlers: { listManualDecisions: list, answerManualDecision: answer, markManualDecisionHandled: markHandled } };
}

// Delivered asks consume their key. Give the bot one fresh key for all retries
// of the follow-up, without treating the request for context as consent.
function clarificationMessage(row: Row, text: string) {
  return [
    `The user asked for clarification (key: ${row.key}). No decision or approval was given.`,
    `Asked: ${new Date(row.createdAt).toISOString()}. Question: ${row.question}`,
    `User request: ${text}`,
    "Check the current state and newer instructions. Do not carry out the proposed action.",
    `If still needed, explain the options and your recommendation, then ask again in this chat with bb team ask --key followup-${row.id} --question "<short question>" and a separate --choice for each real option. The previous key is closed.`,
  ].join("\n");
}

const age = (ms: number) => {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 120) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`;
};

/**
 * The question and answer stay verbatim. An answer can arrive long after the ask, or queue
 * behind other turns, so it carries its times and a re-check before any action.
 */
export function answerMessage(row: { key: string; question: string; createdAt: number }, answer: string, now: number) {
  return [
    `The user answered your decision request (key: ${row.key}).`,
    `Asked: ${new Date(row.createdAt).toISOString()} (${age(now - row.createdAt)} before this answer). Answered: ${new Date(now).toISOString()}.`,
    `Question: ${row.question}`,
    `Answer: ${answer}`,
    "Before acting, check the current state and anything the user said in this chat since the question was asked. If it is already done, superseded or no longer wanted, take no action and say so in one line. Otherwise act only within this question.",
  ].join("\n");
}
