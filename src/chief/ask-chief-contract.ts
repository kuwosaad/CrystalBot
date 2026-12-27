import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const askChiefId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const askChiefState = z.enum(["sent", "queued", "duplicate", "unconfirmed"]);

const delivery = z.object({ state: askChiefState, chiefThreadId: askChiefId, requestId: askChiefId }).strict();

export const askChiefContract = defineRpcContract({
  askChief: {
    input: z.object({ threadId: askChiefId, text: z.string().min(1).max(4000), requestId: askChiefId.optional() }).strict(),
    output: z.union([delivery, z.object({ state: z.literal("refused"), message: z.string() }).strict()]),
  },
});

export type AskChiefResult = z.infer<typeof delivery>;
