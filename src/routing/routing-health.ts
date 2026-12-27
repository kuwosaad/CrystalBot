import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const routingHealthContract = defineRpcContract({
  routingHealth: {
    input: z.object({ providerId: z.string().min(1).max(80) }).strict(),
    output: z.object({ providerId: z.string(), status: z.literal("unknown"), reason: z.string() }).strict(),
  },
});

/** Usage data is not scoped to the execution account or observation time. */
export async function routingHealth(_bb: BbPluginApi, providerId: string) {
  return { providerId, status: "unknown" as const, reason: "Execution-scoped usage data is unavailable." };
}
