import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const handoff = z.object({
  from: z.string(),
  to: z.string(),
  action: z.enum(["Assigned", "Called", "Message", "Reply", "Update"]),
}).strict();
export type BotHandoff = z.infer<typeof handoff>;

export const botHandoffsContract = defineRpcContract({
  botHandoffs: {
    input: z.object({ keys: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,128}~(task|[1-9][0-9]{0,14}(?:~[A-Za-z0-9_-]{1,128})?)$/)).max(200) }).strict(),
    output: z.record(z.string(), z.array(handoff)),
    keyTags: () => ["bot-deliveries", "role-tasks", "team-roles", "team-names", "team-lineage", "child-privacy", "simple-mode"],
  },
});
