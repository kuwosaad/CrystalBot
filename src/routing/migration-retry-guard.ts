import type { BbPluginApi, MessageDispatchHookContext, MessageDispatchHookDecision } from "@get-bb/plugin-sdk";
import { movingRoles } from "../bots/role-handoff";
import { latestRoleSegment } from "../bots/role-switch";

/** Hold automatic retries of a predecessor after its conversation has moved. */
export async function guardMigratedRetry(
  kv: BbPluginApi["storage"]["kv"],
  context: Pick<MessageDispatchHookContext, "thread" | "queuedMessages" | "initiator">,
): Promise<MessageDispatchHookDecision> {
  if (context.initiator === "user" && !context.queuedMessages.some((row) => row.payload.kind === "retry")) return { action: "proceed" };
  if (movingRoles(kv).has(context.thread.id)) {
    return { action: "wait", reason: "This chat is switching providers.", recheckAt: Date.now() + 5000 };
  }
  const latest = await latestRoleSegment(kv, context.thread.id);
  if (latest === context.thread.id) return { action: "proceed" };
  return { action: "wait", reason: "This chat continued on another harness. Review the queued message before sending it." };
}
