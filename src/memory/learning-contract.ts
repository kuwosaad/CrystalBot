import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const learningQuestion = z.string().min(1).max(1200).regex(/\S/);
export const learningNote = z.string().min(1).max(500).regex(/\S/);
export const conceptId = z.string().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const conceptLevel = z.enum(["solid", "getting there", "shaky"]);
const date = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);
const parkedQuestion = z.object({ question: learningQuestion, date });
const nextQuestion = z.object({ question: learningQuestion, firstMove: learningNote, setAt: date });

const recordFields = {
  version: z.literal(1).optional(),
  next: nextQuestion.nullable(),
  route: z.array(z.object({ title: learningNote, status: z.enum(["done", "current", "upcoming"]) })).max(30),
  concepts: z.array(z.object({
    id: conceptId, title: learningNote, level: conceptLevel, evidence: learningNote, updatedAt: date,
  })).max(100),
  slips: z.array(z.object({
    id: conceptId.optional(), text: learningNote, count: z.number().int().positive(), lastSeen: date,
  })).max(100),
  sessions: z.array(z.object({
    date, topic: learningNote, right: learningNote.optional(), attempt: z.boolean().optional(),
    slips: z.array(learningNote).max(10), next: learningQuestion.optional(), source: z.string().max(240).optional(),
  })).max(100),
  parked: z.array(parkedQuestion).max(100),
};

export const learningRecord = z.object(recordFields);
export const persistedLearningRecord = learningRecord.strict();
export type LearningRecord = z.infer<typeof learningRecord>;

const roleName = z.string().min(1).max(40);
const learningState = z.object({
  enabled: z.boolean(), next: nextQuestion.strict().nullable(), daysSinceLastVisit: z.number().int().nonnegative().nullable(),
}).strict();
export const lessonStartPrefix = "Start with this question: ";
export const lessonActions = ["Simpler", "Show me", "Give me a problem", "I'm stuck", "Done for today"];
const threadId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

export const learningContract = defineRpcContract({
  getLearning: {
    input: z.object({ threadId }).strict(),
    output: learningState,
    tags: () => ["learning-card", "team-roles", "team-names", "team-lineage", "simple-mode"],
  },
  getRoleLearning: {
    input: z.object({ role: roleName }).strict(),
    output: learningState,
    tags: () => ["learning-card", "team-roles"],
  },
  finishUnattemptedLearning: {
    input: z.object({ threadId }).strict(),
    output: z.object({ saved: z.boolean() }).strict(),
  },
  parkLearning: {
    input: z.object({ threadId, question: learningQuestion }).strict(),
    output: parkedQuestion.strict(),
  },
  setRoleLearning: {
    input: z.object({ role: roleName, enabled: z.boolean() }).strict(),
    output: z.object({ enabled: z.boolean() }).strict(),
  },
});
