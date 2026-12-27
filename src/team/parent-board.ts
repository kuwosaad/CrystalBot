import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { verificationStatus } from "../workflows/verification-contract";
import { reviewStage } from "../workflows/review-contract";

/**
 * Data for a parent thread's status board and "Needs you" inbox: one plain
 * line per helper, its open questions and approvals, and whether bb will
 * resume it after a usage limit. The server gathers it; answering a question
 * happens in the browser so bb records it as the user's own action.
 */

const threadId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

export const alertLevels = ["input-only", "all", "muted"] as const;
export type AlertLevel = (typeof alertLevels)[number];
/** Phone alerts for a new parent thread: only when something needs the user. */
export const DEFAULT_ALERT_LEVEL: AlertLevel = "input-only";

const inboxItem = z.object({
  id: z.string(),
  kind: z.enum(["approval", "question", "other"]),
  /** One short line: what the helper wants. */
  title: z.string(),
  detail: z.string().nullable(),
  /** Approve/Deny apply to the exact request the helper is blocked on. */
  canApprove: z.boolean(),
  canDeny: z.boolean(),
  /** A single-choice question can be answered with one tap. */
  questionId: z.string().nullable(),
  options: z.array(z.object({ label: z.string(), value: z.string() })),
});
export type InboxItem = z.infer<typeof inboxItem>;

const retryState = z.union([
  z.object({ kind: z.literal("retry"), at: z.number() }),
  z.object({ kind: z.literal("decline"), reason: z.string() }),
]);
export type RetryState = z.infer<typeof retryState>;

const childDetails = z.object({
  privateHandoff: z.literal(true).optional(),
  privacyUnavailable: z.literal(true).optional(),
  unknownRole: z.literal(true).optional(),
  threadId,
  summary: z.string().nullable(),
  inbox: z.array(inboxItem),
  retry: retryState.nullable(),
  verification: verificationStatus.optional(),
  reviewStage: reviewStage.optional(),
});
export type ChildDetails = z.infer<typeof childDetails>;

/**
 * `<threadId>~<1 when failed>~<state>`. The state part changes only when the
 * row's details can, so a changed helper refetches its own row and nothing else.
 */
const childKey = z.string().regex(/^[A-Za-z0-9_-]{1,128}~[01]~[A-Za-z0-9:_-]{1,200}$/);

export const MAX_BOARD_ROWS = 200;
export const parentBoardContract = defineRpcContract({
  childRows: {
    input: z.object({ keys: z.array(childKey).max(MAX_BOARD_ROWS) }).strict(),
    output: z.record(z.string(), childDetails),
    // A pause on an ancestor can withdraw multiple previews at once.
    keyTags: () => ["verification", "reviews", "team-roles", "team-names", "team-lineage", "child-privacy"],
  },
  getAlertLevel: {
    input: z.object({ threadId }).strict(),
    output: z.object({ level: z.enum(alertLevels) }).strict(),
    tags: ({ threadId: id }) => [`alerts:${id}`],
  },
  setAlertLevel: {
    input: z.object({ threadId, level: z.enum(alertLevels) }).strict(),
    output: z.object({ level: z.enum(alertLevels) }).strict(),
  },
});

export const verificationBoardContract = defineRpcContract({
  codeJobs: {
    input: z.object({ threadIds: z.array(threadId).max(10000) }).strict(),
    output: z.array(threadId),
    tags: () => ["verification"],
  },
});

const MAX_SUMMARY = 160;

/** The first plain sentence of a helper's latest answer, without markdown. */
export function summarize(output: string | null | undefined): string | null {
  if (!output) return null;
  const text = output
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/@thread:[A-Za-z0-9_-]+(#msg=\d+)?/g, "a thread")
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.|>)\s+/gm, "")
    .replace(/[*`~|]/g, "")
    // Underscores only as emphasis, so snake_case names and file names survive.
    .replace(/(^|[^A-Za-z0-9])_+|_+(?=[^A-Za-z0-9]|$)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  const sentence = text.match(/^.*?[.!?](\s|$)/)?.[0].trim() ?? text;
  return sentence.length > MAX_SUMMARY ? `${sentence.slice(0, MAX_SUMMARY - 1).trimEnd()}…` : sentence;
}

function oneLine(value: unknown, max = 120): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

type Loose = Record<string, unknown>;
const record = (value: unknown): Loose => (typeof value === "object" && value !== null ? value as Loose : {});

/** Turns bb's pending interactions into short inbox items. Unknown kinds become "Open it" items. */
export function toInboxItems(interactions: unknown): InboxItem[] {
  if (!Array.isArray(interactions)) return [];
  const items: InboxItem[] = [];
  for (const raw of interactions) {
    const interaction = record(raw);
    if (interaction.status !== "pending" || typeof interaction.id !== "string") continue;
    const payload = record(interaction.payload);
    const base = { id: interaction.id, detail: null, canApprove: false, canDeny: false, questionId: null, options: [] };
    if (payload.kind === "approval") {
      const subject = record(payload.subject);
      const decisions = Array.isArray(payload.availableDecisions) ? payload.availableDecisions : [];
      const simple = ["command", "file_change", "plan", "tool_use"].includes(String(subject.kind));
      const title =
        subject.kind === "command" ? "Wants to run a command" :
        subject.kind === "file_change" ? "Wants to change files" :
        subject.kind === "plan" ? "Wants you to approve its plan" :
        subject.kind === "tool_use" ? `Wants to use ${oneLine(subject.tool, 40) ?? "a tool"}` :
        subject.kind === "permission_grant" ? "Wants extra permissions" : "Needs your approval";
      const detail = subject.kind === "command" ? oneLine(subject.command)
        : subject.kind === "plan" ? oneLine(subject.plan)
          : oneLine(payload.reason);
      items.push({
        ...base,
        kind: "approval",
        title,
        detail,
        canApprove: simple && decisions.includes("allow_once"),
        canDeny: simple && decisions.includes("deny"),
      });
      continue;
    }
    if (payload.kind === "user_question") {
      const questions = Array.isArray(payload.questions) ? payload.questions.map(record) : [];
      const first = questions[0] ?? {};
      const options = Array.isArray(first.options) ? first.options.map(record) : [];
      const tappable = questions.length === 1 && first.multiSelect !== true && options.length > 0 && options.length <= 6;
      items.push({
        ...base,
        kind: "question",
        title: oneLine(first.prompt, 160) ?? "Has a question for you",
        detail: questions.length > 1 ? `${questions.length} questions` : null,
        questionId: tappable && typeof first.id === "string" ? first.id : null,
        options: tappable
          ? options.flatMap((option) => {
            const label = oneLine(option.label, 40);
            const value = typeof option.value === "string" ? option.value : label;
            return label && value ? [{ label, value }] : [];
          })
          : [],
      });
      continue;
    }
    items.push({ ...base, kind: "other", title: oneLine(record(payload).title, 120) ?? "Needs your input" });
  }
  return items;
}

/** Reads provider-retry's last decision for a failed helper. */
export function toRetryState(decision: unknown): RetryState | null {
  const value = record(record(decision).decision);
  if (value.kind === "retry" && typeof value.sendAt === "number") return { kind: "retry", at: value.sendAt };
  if (value.kind === "decline") return { kind: "decline", reason: oneLine(value.reason, 140) ?? "bb won't retry it by itself" };
  return null;
}
