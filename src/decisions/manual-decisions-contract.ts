import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const shortText = (max: number) => z.string().trim().min(1).max(max);

export const manualDecisionRequest = z.object({
  threadId: shortText(200),
  key: shortText(200),
  question: shortText(2000),
  choices: z.array(shortText(200)).min(2).max(8).optional(),
}).strict();

export const manualDecision = manualDecisionRequest.extend({
  id: shortText(100),
  createdAt: z.number().int().nonnegative(),
  state: z.enum(["open", "sending", "uncertain"]),
}).strict();
export type ManualDecision = z.infer<typeof manualDecision>;
export type ManualDecisionRequest = z.infer<typeof manualDecisionRequest>;

export const chiefRateLimitPrompt = {
  question: "Chief hit a rate limit. Should Chief wait for the normal retry or ask me which harness to use before switching? Recheck the failure, pending retry and user holds before acting. Keep existing review gates.",
  choices: ["Wait for normal retry", "Ask me which harness to use"],
};

export const manualDecisionAnswer = z.object({
  id: shortText(100),
  answer: shortText(2000),
  requestChoices: z.boolean().optional(),
}).strict();
export const manualDecisionAnswerResult = z.discriminatedUnion("status", [
  z.object({ status: z.literal("answered") }).strict(),
  z.object({ status: z.literal("expired") }).strict(),
  z.object({ status: z.literal("already_answered") }).strict(),
  z.object({ status: z.literal("in_progress") }).strict(),
  z.object({ status: z.literal("not_found") }).strict(),
  z.object({ status: z.literal("delivery_failed"), message: z.string() }).strict(),
]);
export type ManualDecisionAnswerResult = z.infer<typeof manualDecisionAnswerResult>;

export const manualDecisionsContract = defineRpcContract({
  listManualDecisions: {
    input: z.object({}).strict(),
    output: z.object({ decisions: z.array(manualDecision) }).strict(),
    tags: () => ["manual-decisions"],
  },
  answerManualDecision: {
    input: manualDecisionAnswer,
    output: manualDecisionAnswerResult,
  },
  markManualDecisionHandled: {
    input: z.object({ id: shortText(100) }).strict(),
    output: z.object({ closed: z.boolean() }).strict(),
  },
});
