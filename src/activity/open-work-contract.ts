import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { verificationStatus } from "../workflows/verification-contract";
import { reviewStage } from "../workflows/review-contract";

const threadId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const projectId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const automationId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

export const openWorkGroups = ["stopped", "code", "needsYou", "scheduled"] as const;
export type OpenWorkGroup = (typeof openWorkGroups)[number];

export const openWorkCodeSteps = [
  "awaiting-build",
  "awaiting-receipt",
  "awaiting-review",
  "review-findings",
  "review-blocked",
  "awaiting-live-verification",
  "receipt-mismatch",
  "status-unknown",
] as const;
export type OpenWorkCodeStep = (typeof openWorkCodeSteps)[number];

export const openWorkSourceStatus = z.object({
  status: z.enum(["ok", "partial", "unavailable"]),
  note: z.string().max(240).optional(),
}).strict();
export type OpenWorkSourceStatus = z.infer<typeof openWorkSourceStatus>;

export const openWorkStoppedItem = z.object({
  threadId,
  title: z.string(),
  bot: z.string().nullable(),
  kind: z.enum(["interrupted", "failed"]),
  reason: z.string().nullable(),
  label: z.string(),
  updatedAt: z.number(),
  href: z.string(),
  codeStep: z.enum(openWorkCodeSteps).nullable(),
  codeLabel: z.string().nullable(),
  relatedThreadIds: z.array(threadId),
}).strict();
export type OpenWorkStoppedItem = z.infer<typeof openWorkStoppedItem>;

export const openWorkCodeItem = z.object({
  threadId,
  title: z.string(),
  bot: z.string().nullable(),
  step: z.enum(openWorkCodeSteps),
  label: z.string(),
  receiptKind: z.enum(["none", "local", "live"]),
  verificationStatus,
  reviewStage: reviewStage.nullable(),
  targetPluginId: z.string(),
  targetBot: z.string(),
  updatedAt: z.number(),
  href: z.string(),
  supersededCount: z.number().int().nonnegative(),
  supersededThreadIds: z.array(threadId),
}).strict();
export type OpenWorkCodeItem = z.infer<typeof openWorkCodeItem>;

export const openWorkNeedsYouItem = z.object({
  threadId,
  title: z.string(),
  bot: z.string().nullable(),
  source: z.enum(["manual", "native", "both"]),
  count: z.number().int().positive(),
  label: z.string(),
  keys: z.array(z.string()),
  uncertain: z.boolean(),
  updatedAt: z.number(),
  href: z.string(),
}).strict();
export type OpenWorkNeedsYouItem = z.infer<typeof openWorkNeedsYouItem>;

export const openWorkScheduledItem = z.object({
  id: z.string(),
  kind: z.enum(["scheduled-send", "automation"]),
  threadId: threadId.nullable(),
  title: z.string(),
  bot: z.string().nullable(),
  nextRunAt: z.number().nullable(),
  count: z.number().int().positive(),
  label: z.string(),
  href: z.string().nullable(),
}).strict();
export type OpenWorkScheduledItem = z.infer<typeof openWorkScheduledItem>;

export const openWorkInput = z.object({
  projectId: projectId.optional(),
  role: z.string().trim().min(1).max(40).optional(),
  query: z.string().trim().min(1).max(120).optional(),
  group: z.enum(openWorkGroups).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  rowOffset: z.number().int().nonnegative().optional(),
  eventsCursor: z.number().int().nonnegative().optional(),
  threadOffset: z.number().int().nonnegative().optional(),
  excludeAutomationId: automationId.optional(),
}).strict();
export type OpenWorkInput = z.infer<typeof openWorkInput>;

export const openWorkSnapshot = z.object({
  generatedAt: z.number(),
  scope: z.object({
    chiefThreadId: threadId.nullable(),
    projectId: projectId.nullable(),
    role: z.string().nullable(),
    query: z.string().nullable(),
    group: z.enum(openWorkGroups).nullable(),
    limit: z.number().int().positive(),
  }).strict(),
  counts: z.object({
    total: z.number().int().nonnegative(),
    stopped: z.number().int().nonnegative(),
    code: z.number().int().nonnegative(),
    needsYou: z.number().int().nonnegative(),
    scheduled: z.number().int().nonnegative(),
    supersededCode: z.number().int().nonnegative(),
  }).strict(),
  groups: z.object({
    stopped: z.array(openWorkStoppedItem),
    code: z.array(openWorkCodeItem),
    needsYou: z.array(openWorkNeedsYouItem),
    scheduled: z.array(openWorkScheduledItem),
  }).strict(),
  truncated: z.object({
    threads: z.boolean(),
    events: z.boolean(),
    stopped: z.boolean(),
    code: z.boolean(),
    needsYou: z.boolean(),
    scheduled: z.boolean(),
  }).strict(),
  nextRowOffset: z.number().int().nonnegative().nullable(),
  nextEventsCursor: z.number().int().nonnegative().nullable(),
  nextThreadOffset: z.number().int().nonnegative().nullable(),
  sources: z.object({
    threads: openWorkSourceStatus,
    events: openWorkSourceStatus,
    codeJobs: openWorkSourceStatus,
    needsYou: openWorkSourceStatus,
    scheduledSends: openWorkSourceStatus,
    automations: openWorkSourceStatus,
  }).strict(),
  partial: z.boolean(),
  warnings: z.array(z.string()),
}).strict();
export type OpenWorkSnapshot = z.infer<typeof openWorkSnapshot>;

export const OPEN_WORK_RPC_TAG = "open-work";
export const OPEN_WORK_DIGEST_AUTOMATION_NAME = "Open Work morning digest";

export const openWorkContract = defineRpcContract({
  getOpenWork: {
    input: openWorkInput,
    output: openWorkSnapshot,
    tags: () => [
      OPEN_WORK_RPC_TAG,
      "verification",
      "reviews",
      "manual-decisions",
      "autonomy",
      "simple-mode",
      "team-roles",
      "team-names",
      "team-lineage",
    ],
  },
});
