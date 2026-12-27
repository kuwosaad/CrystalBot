import { z } from "zod";

/**
 * Shapes shared by the traffic-light approval engine, its stored rows and the
 * future dial and log UI. The rules themselves live in `autonomy-policy.ts`.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const time = z.number().int().nonnegative();

export const autonomyMode = z.enum(["careful", "approve-for-me", "hands-off-bounded"]);
export type AutonomyMode = z.infer<typeof autonomyMode>;
/** The modes that last. `hands-off-bounded` only ever sits on top of one, as a lease. */
export const baseMode = autonomyMode.exclude(["hands-off-bounded"]);
export type BaseMode = z.infer<typeof baseMode>;

export const autonomyTier = z.enum(["green", "yellow", "red"]);
export type AutonomyTier = z.infer<typeof autonomyTier>;

export const decisionCategory = z.enum([
  "read-only", "local-edit", "local-test", "local-commit", "temp-cleanup", "presentation", "reversible-choice",
  "external", "spending", "destructive", "os-control", "live-install",
]);
export type DecisionCategory = z.infer<typeof decisionCategory>;

/** The five things only the user approves, whatever the mode or saved rules say. */
export const RED_LINES = {
  spending: "Spends money or changes billing",
  external: "Reaches outside this Mac or goes public",
  destructive: "Could delete real work",
  "os-control": "Uses the screen, Mac permissions or private logins",
  "live-install": "Changes a live install",
} as const satisfies Partial<Record<DecisionCategory, string>>;
export type RedCategory = keyof typeof RED_LINES;
export const isRedCategory = (category: DecisionCategory): category is RedCategory => Object.hasOwn(RED_LINES, category);

/** Saved rules can't even name a red category. */
export const ruleCategory = decisionCategory.exclude(["external", "spending", "destructive", "os-control", "live-install"]);
export type RuleCategory = z.infer<typeof ruleCategory>;

/** Built-in reasons for approving. Each one can be switched off ("tightened") on its own. */
export const BUILTIN_RULES = {
  "builtin:read-only": "Read or search files",
  "builtin:local-edit": "Edit files in the workspace",
  "builtin:local-test": "Run local builds, tests and checks",
  "builtin:local-commit": "Commit on a local feature branch",
  "builtin:temp-cleanup": "Clean up temporary files",
  "builtin:presentation": "Pick how to show something",
  "builtin:handoff": "Pass a message between bots",
  "builtin:package-install": "Install a package in the workspace",
  "builtin:dev-server": "Start a local dev server",
  "builtin:branch-change": "Change or stash a local branch",
  "builtin:commit-unknown-branch": "Commit on the main or an unknown branch",
} as const;
export type BuiltinRuleId = keyof typeof BUILTIN_RULES;
export const isBuiltinRule = (id: string): id is BuiltinRuleId => Object.hasOwn(BUILTIN_RULES, id);

export const policyRuleInput = z.object({
  category: ruleCategory,
  /** One exact command or ask, as `signature` shows it. Null covers the whole category. */
  pattern: text(2000).nullable(),
  /** Null applies to every chat. */
  threadId: text(200).nullable(),
  /** Null keeps the rule until it is revoked. */
  ttlMs: z.number().int().positive().max(365 * 24 * 60 * 60_000).nullable(),
}).strict();
export type PolicyRuleInput = z.infer<typeof policyRuleInput>;

export const policyRule = policyRuleInput.omit({ ttlMs: true }).extend({
  id: text(100), createdAt: time, expiresAt: time.nullable(), revokedAt: time.nullable(),
}).strict();
export type PolicyRule = z.infer<typeof policyRule>;

export const MAX_LEASE_MS = 24 * 60 * 60_000;
export const leaseInput = z.object({
  durationMs: z.number().int().positive().max(MAX_LEASE_MS),
  /** Null covers every chat. */
  threadIds: z.array(text(200)).min(1).max(50).nullable(),
}).strict();
export type LeaseInput = z.infer<typeof leaseInput>;

export const autonomyLease = leaseInput.omit({ durationMs: true }).extend({
  id: text(100), expiresAt: time,
}).strict();
export type AutonomyLease = z.infer<typeof autonomyLease>;

export const setModeInput = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("careful") }).strict(),
  z.object({ mode: z.literal("approve-for-me") }).strict(),
  z.object({ mode: z.literal("hands-off-bounded"), lease: leaseInput }).strict(),
]);
export type SetModeInput = z.infer<typeof setModeInput>;

export const policyState = z.object({
  baseMode,
  lease: autonomyLease.nullable(),
  /** Built-in rules that now ask first, and since when. A saved rule made later still wins. */
  tightened: z.record(z.string(), time),
}).strict();
export type PolicyState = z.infer<typeof policyState>;
/** The dial's default is "Approve for me"; unreadable saved state falls back to Careful instead. */
export const DEFAULT_POLICY: PolicyState = { baseMode: "approve-for-me", lease: null, tightened: {} };
export const CAREFUL_POLICY: PolicyState = { baseMode: "careful", lease: null, tightened: {} };

export const autoApprovalReceipt = z.object({
  id: text(100),
  timestamp: time,
  threadId: text(200),
  providerId: text(200).nullable(),
  tier: autonomyTier,
  category: decisionCategory,
  summary: text(400),
  /** What allowed it: a built-in rule, a saved rule or a lease. */
  ruleId: text(100),
  revocable: z.boolean(),
  revokedAt: time.nullable(),
  /** `unconfirmed` until the approval is known to have been delivered. */
  outcome: z.enum(["unconfirmed", "approved"]),
}).strict();
export type AutoApprovalReceipt = z.infer<typeof autoApprovalReceipt>;

/** A `bb team ask`, plus the category the asking bot gives it. Choices put the recommended one first. */
export const teamAsk = z.object({
  threadId: text(200),
  key: text(200),
  question: text(2000),
  choices: z.array(text(200)).min(2).max(8).optional(),
  category: decisionCategory.optional(),
}).strict();
export type TeamAsk = z.infer<typeof teamAsk>;

const approvalSubject = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("command"), command: z.string(), cwd: z.string().nullable() }),
  // Named so they get a clear reason; neither is ever approved automatically.
  z.object({ kind: z.literal("file_change") }),
  z.object({ kind: z.literal("permission_grant"), toolName: z.string().nullable() }),
  z.object({
    kind: z.literal("tool_use"), tool: z.string(),
    presentation: z.object({ title: z.string().optional(), badge: z.object({ tone: z.string() }).optional() }),
  }),
]);

/** The only BB interaction the engine may answer. Questions, plans, plugin cards and provider prompts don't match. */
export const approvalInteraction = z.object({
  id: text(200),
  threadId: text(200),
  status: z.literal("pending"),
  providerId: text(200),
  origin: z.object({ kind: z.literal("provider") }).optional(),
  payload: z.object({
    kind: z.literal("approval"),
    reason: z.string().nullable(),
    availableDecisions: z.array(z.string()),
    subject: approvalSubject,
  }),
});
export type ApprovalInteraction = z.infer<typeof approvalInteraction>;
