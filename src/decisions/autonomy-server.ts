import type { BbPluginApi, ExperimentalPluginRpcHandlerContext } from "@get-bb/plugin-sdk";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { autonomyContract } from "./autonomy-contract";
import { bbAutonomyDeps, createAutonomyEngine } from "./autonomy-policy";

function requireClient(context: ExperimentalPluginRpcHandlerContext) {
  if (context.experimental_caller.kind !== "client") throw new Error("Open Automatic approvals in Chief’s Bot settings in BB.");
}

export function registerAutonomy(bb: BbPluginApi, options: { onRedLine?: (threadId: string, reason: string) => void | Promise<void> } = {}) {
  const deps = bbAutonomyDeps(bb, {
    bbDataRoot: join(homedir(), ".bb"),
    async protectedPaths() {
      const { plugins } = await bb.sdk.plugins.list();
      if (!plugins.some(p => p.id === bb.pluginId) || plugins.some(p => !isAbsolute(p.rootDir))) {
        throw new Error("Missing install path");
      }
      return [...plugins.map(p => p.rootDir), ...[".codex", ".claude"].map(dir => join(homedir(), dir))];
    },
    onChange: () => bb.rpc.experimental_invalidate(["autonomy"]),
  });
  const engine = createAutonomyEngine({
    ...deps,
    async resolveInteraction(args) {
      const result = await bb.sdk.threads.interactions.resolve(args);
      if (result.id !== args.interactionId || result.threadId !== args.threadId || result.status !== "resolved"
        || !result.resolution || !("decision" in result.resolution) || result.resolution.decision !== "allow_once") {
        throw new Error("Approval unconfirmed");
      }
    },
  });
  bb.events.on("interaction.pending", async ({ thread, interaction }) => {
    if (thread.id !== interaction.threadId || interaction.payload.kind !== "approval") return;
    try {
      const result = await engine.handlePendingInteraction({ interaction });
      if (result.status === "left-pending" && result.classification?.tier === "red") {
        await options.onRedLine?.(interaction.threadId, result.reason);
      }
    } catch {
      bb.log.warn("Couldn’t check an approval. Review the request in its chat.");
    }
  });
  bb.rpc.register(autonomyContract, {
    getAutonomy(_, context) {
      requireClient(context);
      return { ...engine.getState(), receipts: engine.listReceipts() };
    },
    setAutonomyMode(input, context) {
      requireClient(context);
      return engine.setMode(input);
    },
    revokeAutonomyRule({ id }, context) {
      requireClient(context);
      return { revoked: engine.revokeRule(id) };
    },
    revokeAutonomyReceipt({ id }, context) {
      requireClient(context);
      return engine.revokeReceipt(id);
    },
  });
  return engine;
}
