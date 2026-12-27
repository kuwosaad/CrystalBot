import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const threadId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const reviewStage = z.enum(["awaiting", "ready", "dispatching", "assigned", "findings", "passed", "blocked", "unknown"]);
export type ReviewStage = z.infer<typeof reviewStage>;
export const reviewBoardContract = defineRpcContract({
  reviewStages: {
    input: z.object({ threadIds: z.array(threadId).max(10000) }).strict(),
    output: z.array(z.object({ threadId, reviewStage })),
    tags: () => ["reviews"],
  },
});

export function reviewDisplay(stage: ReviewStage | undefined) {
  if (!stage || stage === "passed") return null;
  if (stage === "findings") return { group: "reviewChanges" as const, tone: "reviewChanges" as const, line: "Review found issues that need fixes." };
  if (stage === "blocked" || stage === "unknown") return { group: "reviewBlocked" as const, tone: "reviewBlocked" as const, line: stage === "unknown" ? "Review status is unavailable." : "Independent review is blocked." };
  return { group: "review" as const, tone: "review" as const, line: "Waiting for independent review." };
}
