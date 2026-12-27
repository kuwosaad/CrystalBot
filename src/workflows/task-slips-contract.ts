import { z } from "zod";

const id = z.string().trim().min(1).max(512);
const text = z.string().refine(s => s.trim().length > 0);
export const openSlip = z.object({
  requestKey: id, role: id, kind: z.enum(["code", "paper", "outreach", "plain"]),
  userWords: text.max(12000), outcome: text.max(2000), checks: z.array(text.max(2000)).min(1).max(10),
  maxRounds: z.int().min(1).max(5).default(3), maxTurns: z.int().min(1).max(200).default(20),
  deadline: z.int().positive(),
}).strict();
export type OpenSlip = z.input<typeof openSlip>;
export type SlipState = "open" | "working" | "gating" | "reviewing" | "blocked" | "done" | "cancelled";
export type TaskSlip = z.output<typeof openSlip> & {
  id: string; ownerThread: string; workerThread: string | null; state: SlipState;
  blockedReason: string | null; rounds: number; turns: number; lastFailure: string | null;
  version: number; createdAt: number; updatedAt: number;
};
export type SlipRef = Pick<TaskSlip, "id" | "version">;
