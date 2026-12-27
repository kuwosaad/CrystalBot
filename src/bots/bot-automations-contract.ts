import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { TEAM_NAME_MAX } from "../team/team";

/** Shared by the server (bot-automations.ts) and Bot settings; no Node APIs here. */

export const automationTrigger = z.discriminatedUnion("triggerType", [
  z.object({ triggerType: z.literal("schedule"), cron: z.string(), timezone: z.string() }),
  z.object({ triggerType: z.literal("once"), runAt: z.number() }),
]);
export type AutomationTrigger = z.infer<typeof automationTrigger>;

export const automationRunStatus = z.enum(["running", "succeeded", "failed", "skipped"]);

const score = z.object({ label: z.string().min(1).max(100), value: z.number(), outOf: z.number().positive() })
  .refine(({ value, outOf }) => value >= 0 && value <= outOf);
export const report = z.object({
  asOf: z.number().int().positive(),
  outcome: z.string().max(400).optional(),
  improving: z.string().max(400).optional(),
  scores: z.array(score).max(12).optional(),
});
export const runSummary = z.object({ status: automationRunStatus, startedAt: z.number(), threadId: z.string().nullable() });
export const botAutomation = z.object({
  id: z.string(),
  name: z.string(),
  on: z.boolean(),
  /** A one-time automation that already ran, or whose time passed while it was off. */
  finished: z.boolean(),
  trigger: automationTrigger,
  /** What the bot is told each time. Null when it runs a script instead. */
  prompt: z.string().nullable(),
  /** The one chat it wakes every time. Null when it runs a script or starts a new chat each time. */
  runsIn: z.object({ threadId: z.string(), title: z.string().nullable(), open: z.boolean() }).strict().nullable(),
  /** Where its last run happened, when that was a chat. */
  lastThreadId: z.string().nullable(),
  nextRunAt: z.number().nullable(),
  lastRunAt: z.number().nullable(),
  lastStatus: automationRunStatus.nullable(),
  lastError: z.string().nullable(),
  /** Its next few times by schedule, also while it is off. */
  upcoming: z.array(z.number()),
  execution: z.object({ providerId: z.string(), model: z.string().nullable(), reasoningLevel: z.string().optional() }).optional(),
  recent: z.array(runSummary).optional(),
  report: report.optional(),
  review: z.object({ owner: z.string(), name: z.string(), trigger: automationTrigger, on: z.boolean(),
    lastRunAt: z.number().nullable(), lastStatus: automationRunStatus.nullable(), nextRunAt: z.number().nullable() }).optional(),
}).strict();
export type BotAutomation = z.infer<typeof botAutomation>;

const role = z.string().min(1).max(TEAM_NAME_MAX);
const target = z.object({ role, id: z.string().min(1).max(128) }).strict();
const done = z.object({ ok: z.literal(true) }).strict();

export const botAutomationsContract = defineRpcContract({
  moveBotAutomation: { input: target.extend({ from: z.string().min(1), to: z.string().min(1) }), output: done },
  listBotAutomations: {
    input: z.object({ role }).strict(),
    output: z.object({
      /** False when BB's own Automations plugin is switched off. */
      available: z.boolean(),
      items: z.array(botAutomation),
    }).strict(),
    tags: () => ["bot-automations"],
  },
  setBotAutomationOn: { input: target.extend({ on: z.boolean() }), output: done },
  runBotAutomation: { input: target, output: done },
  deleteBotAutomation: { input: target, output: done },
});
