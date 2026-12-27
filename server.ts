import { shippedState } from "./src/workflows/landing-contract";
import { createLanding } from "./src/workflows/landing";
import { teamInstallSlot } from "./src/workflows/install-slot";
import { registerReflexes } from "./src/reflexes";
import { registerSkillCatalog } from "./src/chat/skills/catalog";
import { registerBotHandoffs } from "./src/team/bot-handoffs";
import { owningChief } from "./src/chief/chief-chats";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { registerAutonomy } from "./src/decisions/autonomy-server";
import { createTaskSlips } from "./src/workflows/task-slips";
import { createQuietJobs } from "./src/workflows/quiet-jobs";
import type { OpenSlip, TaskSlip } from "./src/workflows/task-slips-contract";
import { runPreReviewGate } from "./src/workflows/pre-review-gate";
import { createTeamDrain } from "./src/workflows/team-drain";
import { createWorkflowLoops } from "./src/workflows/workflow-loops";
import { boardPrivacy } from "./src/team/parent-board-privacy";
import { guardMigratedRetry } from "./src/routing/migration-retry-guard";
import { registerSavedTeams } from "./src/bots/saved-teams";
import { registerBotMentions, type ForwardedAttachmentBlock } from "./src/bots/bot-mentions";
import { MENTIONS_COMPANION, mentionsCompanionContract } from "./src/bots/mentions-companion";
import { captureEnabled, confirmTitanOff } from "./src/memory/titan-capture";
import { createTitanBotSwitch } from "./src/memory/titan-bot-switch";
import { companionsContract, GLASS_PLUGIN, installedPluginIds, pluginInstalled, TITAN_PLUGIN } from "./src/interface/companions";
import { wallpaperContract } from "./src/appearance/wallpaper-contract";
import { legacyGlassTint } from "./src/appearance/glass-tint";
import { createWallpaperStore } from "./src/appearance/wallpaper-store";
import { reviewBoardContract } from "./src/workflows/review-contract";
import { connectReviewCompletion, createReviewPipeline, type ReviewKind } from "./src/workflows/review-pipeline";
import { spawnPrivateThread } from "./src/routing/private-spawn";
import { routingHealth, routingHealthContract } from "./src/routing/routing-health";

import { createVerificationRegistry, type BotOf } from "./src/workflows/verification";
import { verificationContract, type JobTarget } from "./src/workflows/verification-contract";
import { learningContract } from "./src/memory/learning-contract";
import { createLearningStore } from "./src/memory/learning-store";
import { createHelperBatches } from "./src/team/helper-batches";
import { registerIncidentNotifier } from "./src/routing/incident-notifier";
import { placeReviewer } from "./src/workflows/reviewer-role";
import { registerRunningProgress } from "./src/activity/running-progress";
import { createQaLeases } from "./src/workflows/qa-leases";
import { manualDecisionsContract } from "./src/decisions/manual-decisions-contract";
import { createManualDecisions } from "./src/decisions/manual-decisions";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { projectColorPalette, type ProjectColorName, type ProjectColorOverrides } from "./src/appearance/project-colors";
import { projectColorContract } from "./src/appearance/project-colors-contract";
import { z } from "zod";
import { DEFAULT_ALERT_LEVEL, alertLevels, parentBoardContract, verificationBoardContract, summarize, toInboxItems, toRetryState, type AlertLevel } from "./src/team/parent-board";
import { creationsContract, botDefaultsContract, roleIdentity, teamContract, turnTimesContract, type RoleRecord } from "./src/team/team";
import { TeamError, createTeamStore } from "./src/team/team-store";
import type { CoordinatorControls } from "./src/team/team-cli";
import { AUTO_CHIEF, createChiefResolver, registerLineage } from "./src/team/lineage-server";
import { registerOpenWork } from "./src/activity/open-work";
import { registerTeamCli } from "./src/team/team-cli";
import { automaticAssignment } from "./src/bots/assignment-defaults";
import { registerAgentConfig } from "./src/bots/agent-config";
import { applyCoordinatorMigration, MIGRATION_MARK, MigrationUndoBlocked, mirrorChiefHistory, planCoordinatorMigration, rollbackCoordinatorMigration } from "./src/chief/coordinator-migration";
import { withRoleHandoff } from "./src/bots/role-handoff";
import { harnessAvailabilityContract, roleChatContract } from "./src/bots/role-chat";
import { composerPermissionRouting, projectPermissionRouting, resolveProviderPermission, type PermissionMode } from "./src/routing/provider-permission";
import { latestRoleSegment, registerRoleSwitch, roleChainIds } from "./src/bots/role-switch";
import { existingThread, registerChatMenuRpc } from "./src/chat/chat-menu";
import { registerBotStepsRpc } from "./src/chat/bot-steps";
import { registerAskChiefRpc } from "./src/chief/ask-chief";
import { createRoleBriefings } from "./src/bots/role-briefings";
import { registerContextPolicy } from "./src/chat/context-policy";
import { registerBotAutomations } from "./src/bots/bot-automations";
import { AUTOMATION_BRIEFING } from "./src/bots/automation-words";
import { createRoleSkills, roleSkillsContract } from "./src/bots/role-skills";
import { createRoleAvatars, roleAvatarsContract } from "./src/bots/role-avatars";
import { chatBubblesContract } from "./src/chat/chat-bubbles-contract";
import { textScaleContract } from "./src/appearance/text-scale-contract";
import { PARENT_THREAD_METADATA, PARENT_THREAD_PROMPT, PARENT_THREAD_TITLE, parentThreadContract } from "./src/team/parent-threads";

const storagePrefix = "project-color:";
const parentPrefix = "parent-thread:";
const threadIdPattern = /^[A-Za-z0-9_-]{1,128}$/;

const threadLevelsSchema = z.object({
  threads: z.record(z.string(), z.object({ own: z.string().nullable() }).passthrough()),
});

export interface RunningThreadsPluginOptions {
  privateRoleSkillsDir?: string;
  workflowRunner?: {
    validate(script: string, ctx: { threadId: string | null; projectId?: string; cwd?: string }): Promise<boolean>;
    run(script: string, args: object, ctx: { threadId: string | null; projectId?: string; cwd?: string }): Promise<unknown>;
  };
}

function reviewInstructions(threadId: string): string {
  return `Before finishing, create a review packet JSON and run bb team review submit ${threadId} <absolute-json-file> --machine <host-id>. Include The user's exact words, original requirements, source, explicit base and revision, artifact paths and SHA-256 digests, proof, and for paper a source ledger or outreach sourced recipient/competitor records. See VERIFICATION.md. The independent reviewer starts automatically once you are idle. Do not claim completion until it clears.`;
}

export default function runningThreadsPlugin(bb: BbPluginApi, pluginOptions: RunningThreadsPluginOptions = {}) {
  type CallerFrame = { threadId: string; chain: ReadonlySet<string>; latest: string };
  const callerContext = new AsyncLocalStorage<CallerFrame | null>();
  const currentCaller = () => callerContext.getStore()?.threadId ?? "";
  const sameSlipActor = (actual: string, expected: string) => {
    const frame = callerContext.getStore();
    if (frame && frame.threadId === actual) {
      // A retired earlier segment can no longer mutate slips once a successor owns the chain.
      if (frame.latest !== actual) return false;
      return actual === expected || frame.chain.has(expected);
    }
    return actual === expected;
  };
  type CodeLaunchMeta = {
    prompt?: string; title?: string; providerId?: string; model?: string; reasoningLevel?: string;
    permissionMode?: PermissionMode; parentNotifications?: "auto" | "stuck" | "off";
    parentThreadId?: string | null; projectId?: string; create?: boolean;
    verificationTarget?: JobTarget; base?: string; files?: string[]; cwd?: string;
  };
  type CompleteMeta = { base?: string; files?: string[]; cwd?: string; summary?: string; picture?: string; reason?: string; place?: Awaited<ReturnType<typeof gatePlace>> };
  type WorkflowRunMeta = { projectId?: string; cwd?: string };
  const codeLaunchContext = new AsyncLocalStorage<CodeLaunchMeta | undefined>();
  const completeContext = new AsyncLocalStorage<CompleteMeta | undefined>();
  const workflowRunContext = new AsyncLocalStorage<WorkflowRunMeta | undefined>();
  const team = createTeamStore(
    bb,
    undefined,
    role => roleSkills.initialize(role, pluginOptions.privateRoleSkillsDir),
    {
      blockWhileOff: (roleName) => titanSwitch.blockWhileOff(roleName),
      beforePrivacyChange: (role, nextTitanPrivate) => titanSwitch.beforeRolePrivacyChange(role, nextTitanPrivate),
    },
  );
  const qa = createQaLeases(bb, team);
  const placementFor = team.placementFor;
  const botOf: BotOf = async id => {
    const placement = await placementFor(id);
    return placement?.kind === "agent" ? placement.agent : null;
  };
  const verification = createVerificationRegistry(bb, botOf, async (id) => {
    const current = await chiefThreadId();
    return (await team.chiefConversations(current)).get(id)?.at(-1) ?? null;
  });
  bb.rpc.register(verificationContract, { async verificationStatus({ threadId }) { return { status: await verification.status(threadId) }; } });
  const learning = createLearningStore(bb, team);
  const manualDecisions = createManualDecisions(bb);
  bb.rpc.register(manualDecisionsContract, manualDecisions.handlers);
  const slips = createTaskSlips({
    db: bb.storage.database(), callerThreadId: currentCaller, sameActor: sameSlipActor,
    onStateChange: manualDecisions.pruneSlipNotices,
  });
  manualDecisions.pruneSlipNotices();
  async function threadChain(threadId: string): Promise<string[]> {
    const chain = await roleChainIds(bb.storage.kv, threadId);
    if (chain.length > 1 || await team.coordinatorRole()) return chain;
    const current = await chiefThreadId().catch(() => null);
    if (!current) return chain;
    const legacy = [...await legacyEarlierChiefs(current), current];
    return legacy.includes(threadId) ? legacy : chain;
  }
  async function latestOwnerThread(threadId: string): Promise<string> {
    return (await threadChain(threadId)).at(-1) ?? threadId;
  }
  async function notifySlipBlocked(slip: TaskSlip | null) {
    if (!slip || slip.state !== "blocked") return;
    try {
      const [rootId] = await roleChainIds(bb.storage.kv, slip.ownerThread).catch(() => [slip.ownerThread]);
      await withRoleHandoff(bb, rootId ?? slip.ownerThread, async () => {
        const targetThread = await latestOwnerThread(slip.ownerThread);
        const owner = await bb.sdk.threads.get({ threadId: targetThread });
        if (!owner || owner.archivedAt != null || owner.deletedAt != null) return;
        // A resume, cancellation or another delivery can win while we wait for the owner handoff.
        const current = slips.get(slip.id);
        if (current.state !== "blocked" || current.version !== slip.version || !slips.noticePending(slip)) return;
        await bb.sdk.threads.send({
          threadId: targetThread,
          mode: "steer-if-supported",
          input: [{
            type: "text", visibility: "agent-only", mentions: [],
            text: `Slip ${slip.id} (${slip.role}, worker ${slip.workerThread}) blocked: ${slip.blockedReason ?? "blocked"}\n` +
              "Resume, pivot, or cancel within your authority. Escalate to the owner only if you cannot resolve it.",
          }],
        });
        slips.noticeDelivered(slip);
      });
    } catch (error) {
      bb.log.warn(`Slip blocked notification for ${slip.id}: ${String(error)}`);
    }
  }
  const autonomy = registerAutonomy(bb, {
    async onRedLine(threadId, reason) {
      try {
        const ids = await roleChainIds(bb.storage.kv, threadId).catch(() => [threadId]);
        const before = slips.forWorker(ids);
        const blocked = slips.blockForWorker(ids, reason);
        if (blocked && blocked.state === "blocked" && before?.state !== "blocked") await notifySlipBlocked(blocked);
      } catch (error) {
        bb.log.warn(`Slip red-line block for ${threadId}: ${String(error)}`);
      }
    },
  });
  bb.events.on("thread.active", ({ thread }) => {
    void (async () => {
      try {
        const ids = await roleChainIds(bb.storage.kv, thread.id).catch(() => [thread.id]);
        const before = slips.forWorker(ids);
        const updated = slips.recordTurn(ids);
        if (updated && updated.state === "blocked" && before?.state !== "blocked") await notifySlipBlocked(updated);
      } catch (error) {
        bb.log.warn(`Slip turn count for ${thread.id}: ${String(error)}`);
      }
    })();
  });
  bb.background.schedule("task-slips-expiry", "* * * * *", async () => {
    try {
      for (const pending of slips.pendingNotices()) await notifySlipBlocked(pending);
    } catch (error) {
      bb.log.warn(`Slip notice sweep: ${String(error)}`);
    }
  });
  // Gates run inside this plugin, so one still open at load was cut off and nobody else can end it.
  for (const ref of slips.gating()) {
    void (async () => {
      const slip = slips.gateInterrupted(ref);
      await bb.sdk.threads.send({
        threadId: await latestRoleSegment(bb.storage.kv, slip.workerThread!),
        mode: "steer-if-supported",
        input: [{
          type: "text", visibility: "agent-only", mentions: [],
          text: `A plugin reload cut off the check for slip ${slip.id}. It doesn't count as a failed gate or a review round. Run bb team complete again the same way.`,
        }],
      });
    })().catch((error: unknown) => bb.log.warn(`Interrupted gate for slip ${ref.id}: ${String(error)}`));
  }
  const teamDrain = createTeamDrain({
    kv: bb.storage.kv,
    callerThreadId: () => callerContext.getStore()?.threadId ?? null,
    async listChats(signal) {
      const [managed, helpers, tasks, sources] = await Promise.all([
        reviews.activeParticipants(), batches.pendingHelpers(), team.tasks(), team.taskSources(),
      ]);
      for (const id of helpers) managed.add(id);
      for (const [id, task] of Object.entries(tasks)) {
        // Legacy tasks without a parent may be personal chats. Only wait on known helpers.
        if (sources[id] === "team" || (sources[id] === undefined && task.origin !== null)) managed.add(id);
      }
      for (const slip of slips.list(true)) {
        if (slip.workerThread && (slip.state === "working" || slip.state === "gating" || slip.state === "reviewing")) {
          managed.add(slip.workerThread);
        }
      }
      const ids = [...managed];
      const found = [];
      for (let offset = 0; offset < ids.length; offset += 200) {
        if (signal.aborted) break;
        const page = await bb.sdk.threads.list({ threadIds: ids.slice(offset, offset + 200), includeHidden: true, archived: false, limit: 200 });
        for (const row of page) {
          const display = (row as { runtime?: { displayStatus?: string } }).runtime?.displayStatus;
          const status = display === "starting" || display === "active" ? display : row.status;
          found.push({ id: row.id, status, managed: managed.has(row.id), hasPendingInteraction: row.hasPendingInteraction });
        }
      }
      return found;
    },
  });
  bb.onDispose(() => teamDrain.dispose());
  const briefings = createRoleBriefings(bb);
  const titanCaptureStatus = z.object({ enabled: z.literal(false), hostId: z.string() });
  const settings = bb.settings.define({
    liquidGlass: {
      type: "boolean",
      label: "Liquid Glass",
      description: "Show glass surfaces in the sidebar and chats. If the separate Liquid Glass plugin is installed, its settings apply instead.",
      default: true,
    },
    animations: {
      type: "boolean",
      label: "Sidebar animations",
      description: "Animate opening a bot's threads and status dots. Reduced-motion settings are always respected.",
      default: true,
    },
    chatBubbles: {
      type: "boolean",
      label: "Chat bubbles",
      description: "Show assistant replies in softly role-tinted chat bubbles matching each bot's colour.",
      default: true,
    },
    largerText: {
      type: "boolean",
      label: "Larger text",
      description: "Increase readable text across BB by one modest step (~1px) on desktop and phone.",
      default: true,
    },
    autoCompactBotChats: {
      type: "boolean",
      label: "Automatically compact idle bot chats",
      description: "Compact newer bot chats with pinned instructions when their context is large.",
      default: false,
    },
    titanPrivateRole: {
      type: "string",
      label: "Legacy private bot for Memory",
      description: "Previous setting. Use bb team role update with --memory-private for new changes.",
      default: "",
    },
    simpleModeChief: {
      type: "string",
      label: "CrystalBot Chief",
      description: "Thread id of the parent thread to show as the chief. Leave empty to use the first parent thread.",
      default: "",
      experimental_schema: z.string().refine((value) => value.trim() === "" || threadIdPattern.test(value.trim()), "Use a thread id like thr_abc123, or leave it empty"),
    },
  });
  const titanOverviewSchema = z.object({
    preferences: z.object({ saveNewChats: z.boolean() }).passthrough(),
  }).passthrough();
  const titanSwitch = createTitanBotSwitch(bb, {
    getLegacyPrivateRole: async () => (await settings.get()).titanPrivateRole,
    clearLegacyPrivateRole: async () => { await settings.experimental_set({ titanPrivateRole: "" }); },
    findRole: (name) => team.findRole(name),
    setRolePrivate: async (roleName) => { await team.updateRole(roleName, { titanPrivate: true }); },
  });
  const isTitanPrivate = (role: Pick<RoleRecord, "name" | "titanPrivate">) => titanSwitch.isBotOff(role);

  async function pauseTitan(threadId: string, expectedHostId?: string) {
    try {
      const status = await bb.sdk.plugins.callRpc({
        pluginId: TITAN_PLUGIN,
        method: "pauseBeforeDispatch",
        input: { threadId },
        outputSchema: titanCaptureStatus,
      });
      if (expectedHostId && status.hostId !== expectedHostId) throw new Error("CrystalBot memory reported a different host");
      bb.rpc.experimental_invalidate(["child-privacy", "running-progress"]);
    } catch (error) {
      // Nothing records chats when the memory plugin isn't installed.
      if (!await pluginInstalled(bb, TITAN_PLUGIN)) return;
      bb.log.warn(`Could not pause memory for ${threadId}: ${String(error)}`);
      throw new Error("BB could not confirm memory saving is off for this private chat.");
    }
  }

  const skillsDelivered = new Set<string>();
  const isPublicChat = async (id: string) => await captureEnabled(bb, id) === true;
  const reviews = createReviewPipeline(bb, verification, pauseTitan, async (id) => {
    skillsDelivered.add(id);
    await team.optOut(id);
  }, slips);
  verification.setShippedCheck(async (id, target) =>
    await shippedState(bb.storage.kv, id, target, await reviews.get(id)) === "verified_live");
  const installSlot = teamInstallSlot(bb);
  const landing = createLanding(bb, reviews, verification, installSlot, undefined, undefined, slips);
  bb.background.schedule("landing-recovery", "* * * * *", () => landing.processQueue(true));
  reviews.onPublicReviewer((id, writer) => placeReviewer(team, id, writer, isPublicChat, isTitanPrivate));
  reviews.onVerdict(async (workerId, result, summary) => {
    const ids = await roleChainIds(bb.storage.kv, workerId).catch(() => [workerId]);
    const slip = slips.forWorker(ids);
    if (result === "pass") await landing.enqueue(workerId).catch(error => bb.log.warn(String(error)));
    if (!slip || slip.state !== "reviewing") return;
    const failure = result === "pass" ? null : createHash("sha256").update(summary.trim()).digest("hex");
    const updated = slips.reviewResult(slip, failure);
    if (updated.state === "blocked") await notifySlipBlocked(updated);
  });
  const batches = createHelperBatches(bb, reviews.ready, async ({ id, parentId, helpers }) => {
    // An inline notice, answered back into the parent: no second wake that could duplicate the report.
    manualDecisions.enqueue({
      threadId: parentId,
      key:
        `helper-batch-unconfirmed:${id.slice(0, 32)}`,
      question: `BB may not have delivered the finished-helpers update to this chat (the send's reply was lost). Check these helpers before relying on it: ${helpers.map((helper) => `@thread:${helper}`).join(", ")}`,
      choices: ["I checked them", "Ask the chat to read their results"],
    });
  }, async (parentId, send) => {
    // A parent that switched models gets the report in the chat that carries on.
    const [rootId] = await roleChainIds(bb.storage.kv, parentId);
    return withRoleHandoff(bb, rootId ?? parentId, async () => send(await latestRoleSegment(bb.storage.kv, parentId)));
  });
  connectReviewCompletion(bb, reviews, batches);
  bb.background.schedule("quiet-jobs", "* * * * *", createQuietJobs(bb, { slips, reviews }));

  // Move the legacy setting onto the bot's own switch at startup and whenever it is set.
  void titanSwitch.applyLegacyRole().catch((error) => bb.log.warn(`Could not migrate role privacy for Memory: ${String(error)}`));
  // The sidebar switch and the Settings page edit the same value.
  settings.onChange((next) => {
    bb.rpc.experimental_invalidate(["simple-mode"]);
    bb.rpc.experimental_invalidate(["chat-bubbles"]);
    bb.rpc.experimental_invalidate(["text-scale"]);
    bb.rpc.experimental_invalidate(["running-progress"]);
    bb.rpc.experimental_invalidate(["team-roles"]);
    if (next.titanPrivateRole.trim()) {
      void titanSwitch.applyLegacyRole().catch((error) => bb.log.warn(`Could not migrate role privacy for Memory: ${String(error)}`));
    }
  });

  async function ownAlertLevel(threadId: string): Promise<string | null> {
    const result = await bb.sdk.plugins.callRpc({
      pluginId: "push-notifications",
      method: "threadNotifications.list",
      input: { threadIds: [threadId] },
      outputSchema: threadLevelsSchema,
    });
    return result.threads[threadId]?.own ?? null;
  }
  async function setAlertLevel(threadId: string, level: AlertLevel) {
    await bb.sdk.plugins.callRpc({
      pluginId: "push-notifications",
      method: "threadNotifications.set",
      input: { threadId, level },
      outputSchema: z.unknown(),
    });
  }
  /**
   * A parent's level also caps its helpers, so "input-only" means a push only
   * when something needs the user; finished work waits for the parent's
   * summary. Never overrides a level the user already chose for the thread.
   */
  async function applyDefaultAlerts(threadId: string) {
    try {
      const own = await ownAlertLevel(threadId);
      if (own === null || own === "inherit") await setAlertLevel(threadId, DEFAULT_ALERT_LEVEL);
    } catch (error) {
      bb.log.warn(`Couldn't set alerts for parent thread ${threadId}: ${String(error)}`);
    }
  }

  bb.rpc.register(chatBubblesContract, {
    async getChatBubbles() {
      const { chatBubbles } = await settings.get();
      return { on: chatBubbles };
    },
  });

  bb.rpc.register(textScaleContract, {
    async getTextScale() {
      const { largerText } = await settings.get();
      return { larger: largerText };
    },
  });

  bb.rpc.register(projectColorContract, {
    async listProjectColors() {
      const keys = await bb.storage.kv.list(storagePrefix);
      const entries = await Promise.all(keys.map(async (key) => {
        const color = await bb.storage.kv.get<ProjectColorName>(key);
        if (!projectColorPalette.some(({ name }) => name === color)) return null;
        return [key.slice(storagePrefix.length), color] as const;
      }));
      return Object.fromEntries(entries.filter((entry) => entry !== null)) as ProjectColorOverrides;
    },
    async setProjectColor({ projectId, colorName }) {
      const key =
        `${storagePrefix}${projectId}`;
      if (colorName === null) {
        await bb.storage.kv.delete(key);
      } else {
        await bb.storage.kv.set(key, colorName);
      }
      bb.rpc.experimental_invalidate(["project-colors"]);
      return { projectId, colorName };
    },
  });

  bb.rpc.register(parentThreadContract, {
    async listParentThreads() {
      const keys = await bb.storage.kv.list(parentPrefix);
      return keys.map((key) => key.slice(parentPrefix.length));
    },
    async setParentThread({ threadId, isParent }) {
      if (isParent) {
        await bb.storage.kv.set(`${parentPrefix}${threadId}`, true);
        await applyDefaultAlerts(threadId);
      }
      else await bb.storage.kv.delete(`${parentPrefix}${threadId}`);
      bb.rpc.experimental_invalidate(["parent-threads", "simple-mode"]);
      return { threadId, isParent };
    },
    async startParentThread({ request, sectionId }) {
      if (!request.input.some((part) => !part.visibility && (part.type !== "text" || part.text.trim()))) {
        throw new Error("Write a message to start the chat.");
      }
      const mode = await resolveProviderPermission(bb, request.providerId, request.permissionMode, composerPermissionRouting(request.environment));
      const briefing = await chiefBriefing();
      const spawnParent = async () => {
        const thread = await bb.sdk.threads.spawn({
          ...request,
          permissionMode: mode,
          title: PARENT_THREAD_TITLE,
          sectionId: sectionId ?? null,
          pluginMetadata: briefing.metadata,
        });
        if (coordinator) await team.assign(thread.id, coordinator.name, { create: false });
        await markParentThread(thread.id);
        return thread.id;
      };
      // A Chief bot without a live main chat gets this one as its main chat, once (startHome serializes
      // two first sends). With a live main chat, this is just another parent chat, as in Classic.
      const coordinator = await team.coordinatorRole();
      if (coordinator && !(coordinator.home && await liveCoordinatorHome(coordinator.home))) {
        try {
          const threadId = await team.startHome(coordinator.name, liveCoordinatorHome, spawnParent);
          await settings.experimental_set({ simpleModeChief: threadId });
          await refreshRoutingChief();
          bb.rpc.experimental_invalidate(["simple-mode", "team-roles", "role-continuations"]);
          return { threadId };
        } catch (error) {
          if (!(error instanceof TeamError) || error.code !== "home_exists") throw error;
        }
      }
      return { threadId: await spawnParent() };
    },
  });

  bb.rpc.register(learningContract, {
    getLearning: ({ threadId }) => learning.getForThread(threadId),
    getRoleLearning: ({ role }) => learning.getForRole(role),
    finishUnattemptedLearning: ({ threadId }) => learning.finishUnattempted(threadId),
    parkLearning: ({ threadId, question }) => learning.parkForThread(threadId, question),
    async setRoleLearning({ role, enabled }) {
      const saved = await team.updateRole(role, { learning: enabled });
      return { enabled: saved.learning === true };
    },
  });

  const LAST_TURN_EVENT_TYPES = [
    "turn/completed",
    "turn/started",
    "turn/input/accepted",
    "client/turn/requested",
    "client/turn/start",
    "system/manager/user_message",
  ] as const;
  const lastTurnTimes = new Map<string, number>();
  const cacheTurn = (id: string, at: number) => {
    if (lastTurnTimes.size >= 500 && !lastTurnTimes.has(id)) {
      const oldest = lastTurnTimes.keys().next().value;
      if (oldest !== undefined) lastTurnTimes.delete(oldest);
    }
    lastTurnTimes.set(id, at);
    return at;
  };
  const recordLastTurnTime = (id: string) => {
    cacheTurn(id, Date.now());
    bb.rpc.experimental_invalidate(["thread-turn-times"]);
  };
  for (const eventName of ["thread.active", "thread.idle", "thread.failed"] as const) {
    bb.events.on(eventName, ({ thread }) => {
      const id = (thread as unknown as { id?: string })?.id;
      if (typeof id === "string") recordLastTurnTime(id);
    });
  }
  bb.events.on("turn.failed", (event) => {
    if (typeof event.threadId === "string") recordLastTurnTime(event.threadId);
  });
  bb.rpc.register(turnTimesContract, {
    async listLastTurnTimes({ threadIds }) {
      return Object.fromEntries(await Promise.all(threadIds.map(async id => {
        const cached = lastTurnTimes.get(id);
        if (cached !== undefined) return [id, cached];
        const rows = await bb.sdk.threads.events.list({
          threadId: id, order: "desc", limit: "1", types: LAST_TURN_EVENT_TYPES,
        }).catch(() => null);
        // A live completion can race the cold history read. Never roll it back.
        return [id, lastTurnTimes.get(id) ?? (rows ? cacheTurn(id, rows[0]?.createdAt ?? 0) : 0)];
      })));
    },
  });

  bb.rpc.register(companionsContract, {
    async installedCompanions() {
      const ids = await installedPluginIds(bb);
      return { glass: ids?.has(GLASS_PLUGIN) ?? true, focus: ids?.has("focus-layout") ?? true };
    },
  });
  bb.rpc.register(botDefaultsContract, {
    async assignmentDefault({ projectId }) {
      try {
        const askedBy = await chiefThreadId();
        return await automaticAssignment(bb, { projectId: await taskProject(projectId, projectId ? null : askedBy), askedBy });
      } catch (error) {
        if (error instanceof TeamError) return { problem: `${error.message} ${error.hint}` };
        throw error;
      }
    },
    async titanStatus() {
      let plugins: Awaited<ReturnType<typeof bb.sdk.plugins.list>>["plugins"];
      try {
        ({ plugins } = await bb.sdk.plugins.list());
      } catch {
        return { state: "ready" as const };
      }
      const titan = plugins.find((plugin) => plugin.id === "titan-memory");
      if (!titan) return { state: "not-installed" as const };
      const status = (titan as { status?: string }).status;
      if (!titan.enabled || (status !== undefined && status !== "running")) {
        return { state: "disabled" as const };
      }
      try {
        const { values } = await bb.sdk.plugins.getSettings({ pluginId: "titan-memory" });
        if (values.automaticMemory !== true) return { state: "sharing-off" as const };
      } catch {
        return { state: "ready" as const };
      }
      try {
        const overview = await bb.sdk.plugins.callRpc({
          pluginId: "titan-memory",
          method: "getSettingsOverview",
          input: {},
          outputSchema: titanOverviewSchema,
        });
        if (overview.preferences.saveNewChats === false) return { state: "sharing-off" as const };
      } catch {
        // Older Titan build without getSettingsOverview.
      }
      return { state: "ready" as const };
    },
    botHasLearning: ({ role, expectedRoleId }) => team.botHasLearning(role, expectedRoleId),
    deleteBot: async ({ role, expectedRoleId, deleteLearning }, context) => {
      if (context.experimental_caller.kind !== "client") throw new Error("Open Bot settings in BB.");
      try {
        await team.deleteRole(role, { expectedRoleId, unassign: true, deleteLearning });
        return "deleted" as const;
      } catch (error) {
        if (error instanceof TeamError && error.code === "learning_history_exists") return "needsLearning" as const;
        throw error;
      }
    },
    updateBot: ({ role, ...patch }) => {
      if ((patch.execution !== undefined || patch.titanPrivate !== undefined) && !patch.expectedRoleId)
        throw new Error("Reopen bot settings before changing defaults.");
      return team.updateRole(role, patch);
    },
  });

  registerBotStepsRpc(bb, {
    findRole: (name) => team.findRole(name),
    coordinatorRole: () => team.coordinatorRole(),
  });

  bb.rpc.register(teamContract, {
    async getSimpleMode() {
      const { animations } = await settings.get();
      // The effective Chief, so the sidebar, cards and CLI never disagree.
      return { on: true, chiefThreadId: await chiefThreadId().catch(() => null), animations };
    },
    coordinatorChain: async () => (await coordinator.history()).chain,
    // Old clients still call this RPC. Leave saved settings untouched for Undo.
    async setSimpleMode() {
      return { on: true };
    },
    listRoles: async () => {
      const visible = await qa.visibleRoles(await team.listRoles());
      const coordinator = await team.coordinatorRole();
      const chief = coordinator ?? { ...await team.legacyChiefProfile(), profileOnly: true as const };
      return Promise.all([chief, ...visible].map(async (role) => ({
        ...role,
        effectiveTitanPrivate: await isTitanPrivate(role),
      })));
    },
    async createAgent({ name, description, eyes, shape, eyeColor, color, execution, titanPrivate, firstTask }) {
      const role = await team.createRole({ adoptStarter: true, name, description, eyes, shape, eyeColor, color, execution, titanPrivate });
      if (!firstTask) return { role, threadId: null };
      try {
        const { threadId } = await spawnIntoRole({ role: role.name, expectedRoleId: roleIdentity(role), ...firstTask });
        return { role, threadId };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not start the thread.";
        return { role, threadId: null, firstTaskError: message.slice(0, 400) };
      }
    },
    listTeamNames: () => team.teamNames(),
    listRoleTasks: () => team.tasks(),
    async setRoleHome({ role, threadId }) {
      if (threadId !== null) {
        const thread = await bb.sdk.threads.get({ threadId }).catch(() => null);
        if (!thread || thread.archivedAt !== null || thread.deletedAt !== null) throw new Error("Pick an active chat as the main chat.");
        // A task stays a task across its linked parts (including ones made before markers were carried).
        const [parts, tasks] = await Promise.all([roleChainIds(bb.storage.kv, threadId), team.tasks()]);
        if (parts.some((part) => tasks[part])) throw new Error("That chat is one of this bot's tasks, so it can't be the main chat. Start a main chat instead.");
      }
      try {
        const saved = await team.setHome(role, threadId);
        if (saved.isCoordinator) {
          await settings.experimental_set({ simpleModeChief: threadId ?? "" });
          await refreshRoutingChief();
          bb.rpc.experimental_invalidate(["simple-mode", "role-continuations"]);
        }
        return { role: saved.name, home: saved.home ?? null };
      } catch (error) {
        if (error instanceof TeamError) throw new Error(`${error.message}${error.hint ? ` ${error.hint}` : ""}`);
        throw error;
      }
    },
    listLineage: async () => {
      const { edges, optedOut, frozen } = await team.lineage(true);
      return { edges: { ...edges }, optedOut: [...optedOut], frozen: { ...frozen } };
    },
    async setNotOnTeam({ threadId, off }) {
      if (off) await team.optOut(threadId);
      else await team.unassign(threadId);
      return { threadId, off };
    },
    async agentHistory({ name, summaries = true }) {
      const rows = await team.history(name, { summaries: summaries ? 5 : 0 });
      return { threads: rows.map(({ status: _status, ...row }) => row) };
    },
    async setTeamName({ threadId, name }) {
      // The sidebar's "Custom name…" makes a new role on the fly.
      if (name === null) {
        await team.unassign(threadId);
        return { threadId, name: null };
      }
      const role = await team.assign(threadId, name, { create: true });
      // A thread that joins a role gets that role's skills right away.
      void roleSkills.notifyThread(threadId, role.name);
      return { threadId, name: role.name };
    },
  });

  // One effective Chief for the sidebar, the CLI and spawns (EDGE-CASES.md B1).
  const resolver = (chosenChief: () => Promise<string>) => createChiefResolver(bb, {
    team,
    chosenChief,
    parentIds: async () => {
      if (!await team.coordinatorRole()) return (await bb.storage.kv.list(parentPrefix)).map((key) => key.slice(parentPrefix.length));
      const chats = await team.chiefConversations(null);
      return [...chats.keys()].filter(id => chats.get(id)?.at(-1) === id);
    },
  });
  // The coordinator's main chat (or, before the migration, the pinned setting), followed to its latest part.
  const chosenChief = async () => {
    const stored = (await team.coordinatorRole())?.home ?? (await settings.get()).simpleModeChief.trim();
    return threadIdPattern.test(stored) ? latestRoleSegment(bb.storage.kv, stored) : stored;
  };
  const chiefThreadId = resolver(chosenChief);
  team.useChief(chiefThreadId);
  const watchPolicy = {
    managedReviewers: reviews.managedReviewers,
    isPrivateRoleHelper: async (id: string) => {
      const placement = await placementFor(id);
      if (placement?.kind !== "agent") return false;
      const role = await team.findRole(placement.agent);
      return role ? isTitanPrivate(role) : false;
    },
    optedOut: async () => (await team.lineage()).optedOut,
  };
  registerIncidentNotifier(bb, {
    coordinator: chiefThreadId,
    conversations: team.chiefConversations,
    policy: {
      ...watchPolicy,
      inBatch: batches.contains,
      reviewWaiting: async (id) => { const job = await reviews.get(id); return !!job && !job.delivered; },
    },
    card: manualDecisions.enqueue,
  });
  // Earlier parts of the Chief's linked chat keep their helpers with the Chief (lineage).
  // Read straight from storage: lineage calls this while resolving the Chief.
  // Before the migration runs, the old chief:history still names the earlier chats.
  const legacyEarlierChiefs = async (pinned: string) => {
    const history = await bb.storage.kv.get<{ threadId?: unknown }[]>("chief:history");
    const ids = (Array.isArray(history) ? history : []).map((entry) => entry?.threadId).filter((id): id is string => typeof id === "string" && threadIdPattern.test(id) && id !== pinned);
    return [...new Set(ids)];
  };
  team.useEarlierChiefs(async () => {
    const role = await team.coordinatorRole();
    const stored = role?.home ?? (await settings.get()).simpleModeChief.trim();
    if (!threadIdPattern.test(stored)) return [];
    const chain = await roleChainIds(bb.storage.kv, stored);
    return chain.length > 1 || role ? chain.slice(0, -1) : legacyEarlierChiefs(stored);
  });
  registerLineage(bb, { team });

  // Custom animated/static character avatars per role (role-avatars.ts).
  const avatarRouteBase = bb.http && typeof bb.http.route === "function"
    ? `/api/v1/plugins/${encodeURIComponent(bb.pluginId)}/http/avatar`
    : undefined;
  const roleAvatars = createRoleAvatars(bb, avatarRouteBase ? { httpAvatarBase: avatarRouteBase } : undefined);
  if (avatarRouteBase) {
    bb.http.route("GET", "/avatar", async (context) => {
      const role = context.req.query("role")?.trim() ?? "";
      const kindParam = context.req.query("kind");
      const kind = kindParam === "still" ? "still" : kindParam === "animated" || !kindParam ? "animated" : null;
      if (!role || role.length > 40 || !kind) {
        return new Response("Invalid avatar request", { status: 400 });
      }
      const asset = await roleAvatars.readBinary(role, kind);
      if (!asset) return new Response("Avatar not found", { status: 404 });
      return new Response(new Uint8Array(asset.buf), {
        status: 200,
        headers: {
          "content-type": asset.mime,
          "cache-control": "private, max-age=31536000, immutable",
          "x-content-type-options": "nosniff",
        },
      });
    }, { auth: "local" });
  }
  bb.rpc.register(creationsContract, {
    async listCrystalBots() {
      const chief = await team.coordinatorRole() ?? await team.legacyChiefProfile();
      const roles = [chief, ...await qa.visibleRoles(await team.listRoles())];
      const visible = [];
      for (const role of roles) if (!await isTitanPrivate(role)) visible.push(role);
      const groups = await team.membersOf(visible.map(role => role.name));
      const ids = groups.flat().filter(row => !row.archivedOnly).map(row => row.id);
      const chats = [];
      for (let i = 0; i < ids.length; i += 200) {
        chats.push(...await bb.sdk.threads.list({ threadIds: ids.slice(i, i + 200), archived: false, limit: 200 }));
      }
      const latest = chats.sort((a, b) => b.updatedAt - a.updatedAt);
      const images = avatarRouteBase ? await roleAvatars.listAll() : {};
      return visible.map((role, index) => {
        const owned = new Set(groups[index].filter(row => !row.archivedOnly).map(row => row.id));
        const rows = latest.filter(chat => owned.has(chat.id));
        const waiting = rows.find(chat => chat.hasPendingInteraction);
        const current = waiting ?? rows.find(chat => chat.status === "active") ?? rows[0];
        const image = images[role.name.trim().toLocaleLowerCase()];
        return {
          name: role.name, displayName: role.displayName || role.name, color: role.color,
          avatar: image?.dataUrl ?? null, avatarStill: image?.stillDataUrl ?? null,
          shape: role.shape ?? null, eyes: role.eyes, eyeColor: role.eyeColor ?? null,
          needsYou: !!waiting, status: current?.status ?? "idle", threadId: current?.id ?? null,
          threadIds: rows.map(chat => chat.id),
        };
      });
    },
  });
  bb.rpc.register(roleAvatarsContract, {
    listRoleAvatars: () => roleAvatars.listAll(),
    listAvatarLibrary: () => roleAvatars.listLibrary(),
    listAvatarPreviews: () => roleAvatars.listLibraryPreviews(),
    async setRoleAvatar({ role, ref, label }) {
      const target = role.trim().toLocaleLowerCase() === "chief" ? "Chief" : (await team.requireRole(role)).name;
      return roleAvatars.set(target, ref, label);
    },
  });

  const roleSkills = createRoleSkills(bb, { team });
  bb.rpc.register(roleSkillsContract, {
    async listRoleSkills({ role }) {
      return roleSkills.list((await team.requireRole(role)).name);
    },
    async addRoleSkill({ role, skill, expectedRoleId }) {
      const bot = await team.requireRole(role);
      return roleSkills.add(bot.name, skill, expectedRoleId ?? roleIdentity(bot));
    },
    async removeRoleSkill({ role, name, expectedRoleId }) {
      const bot = await team.requireRole(role);
      return { removed: await roleSkills.remove(bot.name, name, expectedRoleId ?? roleIdentity(bot)) };
    },
  });
  // A thread that inherits a role through its parent (not assigned, not spawned
  // into the role here) gets the skills message once its placement is known.
  bb.events.on("thread.created", ({ thread }) => {
    const id = (thread as unknown as { id: string }).id;
    setTimeout(() => {
      void (async () => {
        if (skillsDelivered.has(id) || thread.parentNotifications === "off") return;
        const placement = await placementFor(id);
        if (placement?.kind === "agent" && placement.source === "inherited") {
          skillsDelivered.add(id);
          await roleSkills.notifyThread(id, placement.agent);
        }
      })().catch((error) => bb.log.warn(`Role skills for ${id}: ${String(error)}`));
    }, 2000);
  });
  /** Where a bot's new task runs: the named project, else its parent's, else the personal one. */
  async function taskProject(projectId: string | null | undefined, parentThreadId: string | null | undefined): Promise<string> {
    if (projectId) return projectId;
    if (parentThreadId) {
      const parent = await bb.sdk.threads.get({ threadId: parentThreadId }).catch(() => null) as { projectId?: string } | null;
      if (parent?.projectId) return parent.projectId;
    }
    const projects = await bb.sdk.projects.list({ includePersonal: true }) as unknown as { id: string; isPersonal?: boolean }[];
    const id = projects.find((project) => project.isPersonal)?.id ?? projects[0]?.id;
    if (!id) throw new TeamError("No project to start the thread in.", "no_project", "Run this from inside a bb thread.");
    return id;
  }
  const memoryLine = 'Before you start, look up this job\'s subject in CrystalBot memory (`memory_search`, or `bb memory "words"`). Open the chat before relying on it.';
  async function memoryPrefix(role: string, prompt: string, context?: string) {
    if (role.trim().toLowerCase() === "reviewer" || prompt.includes(memoryLine) || context?.includes(memoryLine)) return "";
    try {
      const { plugins } = await bb.sdk.plugins.list();
      if (plugins.some(plugin => plugin.id === TITAN_PLUGIN && plugin.enabled)) {
        return `${memoryLine}\n\n`;
      }
    } catch {
      // An optional companion lookup must never block dispatch.
    }
    return "";
  }

  /** Starts a thread straight into a role, as a helper of the Chief unless told otherwise. */
  async function spawnIntoRole(input: {
    agentContext?: string; expectedRoleId?: string;
    role: string; prompt: string; attachments?: ForwardedAttachmentBlock[]; attachmentExpiresAt?: number;
    recheckSourcePrivate?: () => Promise<boolean>; recheckPolicyAllowed?: () => Promise<boolean>;
    title?: string; providerId?: string; model?: string; reasoningLevel?: string;
    permissionMode?: PermissionMode; parentNotifications?: "auto" | "stuck" | "off";
    parentThreadId?: string | null; callerThreadId?: string; projectId?: string; create?: boolean; verificationTarget?: JobTarget; job?: ReviewKind; privateHandoff?: boolean;
  }) {
    const existing = await team.findRole(input.role);
    if (!existing && !input.create) await team.requireRole(input.role);
    if (input.expectedRoleId !== undefined && (!existing || roleIdentity(existing) !== input.expectedRoleId)) {
      throw new Error("Selected bot changed before dispatch");
    }
    if (existing?.isCoordinator) throw new TeamError("Chief can’t be spawned as a helper.", "coordinator_role", "Start a new chat on the Chief page.");
    let parentThreadId = input.parentThreadId;
    if (parentThreadId === undefined) {
      const current = await chiefThreadId();
      let owner: string | null = null;
      if (input.callerThreadId) {
        try {
          owner = await owningChief(bb, await team.chiefConversations(current), input.callerThreadId);
        } catch {
          throw new TeamError(
            "Couldn't check which Chief owns this chat right now.",
            "chief_unknown",
            "Nothing was created. Try again in a moment.",
          );
        }
      }
      parentThreadId = owner && owner !== current ? await liveCoordinatorHome(owner) ?? current : current;
    }
    const parent = parentThreadId
      ? await bb.sdk.threads.get({ threadId: parentThreadId }).catch(() => null) : null;
    const projectId = await taskProject(input.projectId ?? parent?.projectId, parentThreadId);
    const workspace = parent?.environmentId && parent.projectId === projectId
      ? await bb.sdk.environments.get({ environmentId: parent.environmentId }).catch(() => null) : null;
    const defaults = input.providerId || input.model || existing?.execution?.providerId ? null
      : parent?.providerId ? { ...await bb.sdk.threads.defaultExecutionOptions({ threadId: parent.id }).catch(() => null), providerId: parent.providerId }
      : await automaticAssignment(bb, { projectId, askedBy: input.callerThreadId ?? parentThreadId });
    const providerId = input.providerId ?? existing?.execution?.providerId ?? defaults?.providerId;
    const model = input.model ?? (providerId === existing?.execution?.providerId ? existing?.execution?.model : undefined) ?? defaults?.model;
    const reasoningLevel = input.reasoningLevel ?? defaults?.reasoningLevel;
    const projectProvider = providerId ? null : await Promise.resolve()
      .then(() => bb.sdk.projects.defaultExecutionOptions({ projectId }))
      .catch(() => null);
    const targetProvider = providerId ?? projectProvider?.providerId;
    if (input.permissionMode && !targetProvider) {
      throw new TeamError("Couldn't determine which provider should use the requested permission mode.", "no_provider", "Pass --provider when you set --permission-mode.");
    }
    const mode = targetProvider && input.permissionMode ? await resolveProviderPermission(
      bb, targetProvider, input.permissionMode ?? projectProvider?.permissionMode, await projectPermissionRouting(bb, projectId),
    ) : undefined;
    const roleName = existing?.name ?? input.role;
    const record = existing ?? { name: roleName, description: "" };
    const briefing = await roleBriefing(record);
    const prefix = input.privateHandoff ? "" : await memoryPrefix(roleName, input.prompt, input.agentContext);
    // After all async briefing/permission work, re-read canonical destination role (including
    // legacy privacy setting), fresh source privacy, and uncached attachment policy. Fail closed
    // on any lookup error or ambiguity, then check expiry with zero intervening awaits.
    const [destination, latestSourcePrivate, latestPolicyAllowed] = await Promise.all([
      (async () => {
        const latest = await team.findRole(roleName);
        const privateRole = !latest && !input.create ? true : await isTitanPrivate(latest ?? record);
        return { latest, privateRole };
      })().catch(() => null),
      input.recheckSourcePrivate ? input.recheckSourcePrivate().catch(() => true) : Promise.resolve(false),
      input.attachments?.length && input.recheckPolicyAllowed ? input.recheckPolicyAllowed().catch(() => false) : Promise.resolve(true),
    ]);
    if (input.expectedRoleId !== undefined && (!destination?.latest || roleIdentity(destination.latest) !== input.expectedRoleId)) {
      throw new Error("Selected bot changed before dispatch");
    }
    const privateRole = Boolean(input.privateHandoff) || !destination || destination.privateRole || latestSourcePrivate;
    const attachmentsExpired = typeof input.attachmentExpiresAt === "number" && Date.now() > input.attachmentExpiresAt;
    const attachmentsDroppedReason: "private" | "policy" | "expired" | undefined = !input.attachments?.length
      ? undefined
      : privateRole ? "private"
        : !latestPolicyAllowed ? "policy"
          : attachmentsExpired ? "expired" : undefined;
    const safeAttachments = attachmentsDroppedReason ? undefined : input.attachments;
    // Mentions relay the user's exact message after a separate agent-only introduction.
    const agentContext = input.agentContext && !privateRole ? prefix + input.agentContext : input.agentContext;
    const prompt = privateRole || input.agentContext ? input.prompt : prefix + input.prompt;
    const thread = await spawnRoleThread(record, {
      projectId,
      environment: workspace?.status === "ready" ? { type: "reuse", environmentId: workspace.id } : { type: "project-default" },
      ...(agentContext || safeAttachments?.length
        ? { input: [
          ...(agentContext ? [{ type: "text" as const, visibility: "agent-only" as const, text: agentContext, mentions: [] }] : []),
          { type: "text" as const, text: prompt, mentions: [] },
          ...safeAttachments ?? [],
        ] }
        : { prompt }),
      pluginMetadata: briefing.metadata,
      ...(input.title ? { title: input.title } : {}),
      ...(providerId ? { providerId } : {}),
      ...(model ? { model } : {}),
      ...(reasoningLevel ? { reasoningLevel } : {}),
      ...(mode ? { permissionMode: mode } : {}),
      executionInputSources: {
        ...(mode ? { permissionMode: "explicit" } : {}),
        ...(providerId ? { providerId: "explicit" } : {}),
        ...(model ? { model: "explicit" } : {}),
        ...(reasoningLevel ? { reasoningLevel: "explicit" } : {}),
      },
      ...(parentThreadId ? { parentThreadId } : {}),
      ...(input.job ? { parentNotifications: input.parentNotifications === "off" ? "off" as const : "stuck" as const } : input.parentNotifications ? { parentNotifications: input.parentNotifications } : {}),
    }, privateRole, input.job ? async (threadId) => {
      const target = input.verificationTarget;
      await reviews.register(threadId, input.job!, parentThreadId ?? null, input.parentNotifications !== "stuck" && input.parentNotifications !== "off" && !privateRole, input.parentNotifications !== "off" && !privateRole, model, input.parentNotifications !== "off");
      if (target) await verification.register(threadId, target, true);
      const instructions = reviewInstructions(threadId);
      if (!target) return `${prompt}\n\n${instructions}`;
      return `${prompt}

This is a code job. Before reporting completion, submit a receipt with bb team verification submit ${threadId} <absolute-receipt-json> --machine ${target.hostId}. Expected target: ${JSON.stringify(target)}. ${target.revision ? "The build identity is already pinned." : `After building, pin the result once with bb team verification pin ${threadId} --revision <work-revision> --digest <installed-file-sha256>.`} Receipt JSON must contain version: 1, target: the expected target above plus installedDigest, revision and, for live checks, targetThreadId; kind: local or live, checkedAt: ISO timestamp, evidencePath: absolute path on that host, evidenceDigest: SHA-256 of the evidence, and description: what was checked. Use live only after checking the named target thread and installed build. A receipt records your evidence; it does not replace independent code review.\n\n${instructions}`;
    } : undefined);
    skillsDelivered.add(thread.id);
    const role = await team.assign(thread.id, existing?.name ?? input.role, { create: true, spawned: true });
    // Assigned work is a task of that bot, never a candidate for its main chat.
    const route = await team.assignedBy(input.callerThreadId, role, input.job ? "Assigned" : "Called").catch(() => undefined);
    await team.markTask(thread.id, { role: role.name, origin: parentThreadId ?? null, createdAt: Date.now() }, "team", route);
    return {
      threadId: thread.id,
      role,
      parentThreadId,
      ...(attachmentsDroppedReason ? { attachmentsDropped: true, attachmentsDroppedReason } : {}),
      ...(privateRole ? { privateHandoff: true, note: "Notifications off for private role." } : {}),
    };
  }

  const markParentThread = async (threadId: string) => {
    await bb.storage.kv.set(`${parentPrefix}${threadId}`, true);
    await applyDefaultAlerts(threadId);
    bb.rpc.experimental_invalidate(["parent-threads", "simple-mode"]);
  };
  // bb's configure hook is synchronous, so it reads the current Chief from this cache.
  let routingChief: string | null = null;
  let resolution = 0;
  async function refreshRoutingChief() {
    const version = ++resolution;
    const effective = await chiefThreadId().catch(() => null);
    if (version === resolution) routingChief = effective;
    return effective;
  }
  void refreshRoutingChief();
  settings.onChange(() => {
    routingChief = null;
    void refreshRoutingChief();
  });
  registerAgentConfig(bb, {
    briefing: briefings.read,
    isCoordinator: (threadId) => threadId === routingChief,
    coordinatorText: PARENT_THREAD_PROMPT,
  });
  bb.rpc.register(routingHealthContract, { routingHealth: ({ providerId }) => routingHealth(bb, providerId) });
  const wallpapers = createWallpaperStore(bb);
  // Load CrystalBot before retiring the companion's old preset controls.
  let migration: Promise<void> | undefined;
  async function importGlassPreset() {
    if (!await pluginInstalled(bb, GLASS_PLUGIN)) return;
    const settings = await bb.sdk.plugins.getSettings({ pluginId: GLASS_PLUGIN });
    const tint = legacyGlassTint(settings.values);
    if (tint) wallpapers.importTint(tint);
  }
  bb.rpc.register(wallpaperContract, {
    async getWallpaper({ botId }, context) {
      if (context.experimental_caller.kind !== "client") throw new Error("Open Wallpaper in BB.");
      await (migration ??= importGlassPreset().catch(() => {
        bb.log.warn("Could not check the previous Liquid Glass preset.");
        migration = undefined;
      }));
      return wallpapers.get(botId);
    },
    async copyWallpaper(input, context) {
      if (context.experimental_caller.kind !== "client") throw new Error("Open Wallpaper in BB.");
      const saved = wallpapers.copyWallpaper(input);
      bb.rpc.experimental_invalidate(["wallpapers"]);
      return saved;
    },
    async setWallpaper(input, context) {
      if (context.experimental_caller.kind !== "client") throw new Error("Open Wallpaper in BB.");
      const saved = await wallpapers.set(input);
      bb.rpc.experimental_invalidate(["wallpapers"]);
      return saved;
    },
  });

  async function chiefBriefing() {
    return roleBriefing(await team.coordinatorRole() ?? await team.legacyChiefProfile());
  }

  async function roleBriefing(record: Pick<RoleRecord, "name" | "description">) {
    const text = [
      `You are the user's ${record.name} bot. ${record.description.replace(/\s+/g, " ")}`.trim(),
      record.name.toLocaleLowerCase() === "chief" ? PARENT_THREAD_PROMPT : "",
      AUTOMATION_BRIEFING,
      await roleSkills.block(record.name),
    ].filter(Boolean).join("\n\n");
    const metadata = { ...(record.name.toLocaleLowerCase() === "chief" ? PARENT_THREAD_METADATA : {}), ...await briefings.pin(text), roleName: record.name };
    return { text, metadata };
  }

  const countSkills = registerSkillCatalog(bb);
  const reflexes = registerReflexes(bb, {
    async access(id) {
      const placement = await placementFor(id);
      if (placement?.kind === "agent") {
        const role = await team.findRole(placement.agent);
        if (!role || await isTitanPrivate(role)) return null;
      } else if (placement?.kind !== "chief" && placement?.kind !== "chief-helper") return null;
      if (await captureEnabled(bb, id) !== true) return null;
      return placement.kind === "chief" ? "chief" : "agent";
    },
    async job(id) {
      const slip = slips.forWorker(id);
      return { owner: slip?.ownerThread, working: slip?.state === "working", managed: !!await reviews.get(id) };
    },
  });
  const handoffs = registerBotHandoffs(bb, team, isTitanPrivate);
  const roleMetadata = z.object({ roleName: z.string() });
  bb.experimental_hooks.on("message.dispatch", async (context) => {
    const expired = reflexes.guard(context);
    if (expired) return expired;
    handoffs.beforeDispatch(context);
    const drainHold = teamDrain.dispatch(context);
    if (drainHold.action !== "proceed") return drainHold;
    const { thread, parentThreadId, host, input } = context;
    async function proceed() {
      const migration = await guardMigratedRetry(bb.storage.kv, context);
      if (migration.action !== "proceed") return migration;
      try {
        await botMentions.beforeDispatch(context);
      } catch (error) {
        bb.log.warn(`Couldn't prepare bot mentions for ${thread.id}: ${String(error)}`);
      }
      // Keeps the configure hook's view of the current Chief fresh.
      await refreshRoutingChief();
      countSkills(context);
      return reflexes.guard(context) ?? { action: "proceed" as const };
    }
    let role: RoleRecord | null = null;
    try {
      // A child can predate this plugin run. Resolve its live ancestry even
      // before the first bulk read, without listing the entire workspace.
      const placement = await placementFor(thread.id, parentThreadId ?? thread.parentThreadId);
      if (placement?.kind === "agent") role = await team.findRole(placement.agent);
      // A pending spawn may already carry a private role under a public parent.
      const manual = placement?.kind === "agent" && placement.source === "manual";
      if (thread.status === "pending" && !manual && (!role || !await isTitanPrivate(role))) {
        const metadata = roleMetadata.safeParse(await bb.sdk.threads.getPluginMetadata({ threadId: thread.id }));
        if (metadata.success) role = await team.findRole(metadata.data.roleName);
      }
      if (!role || !await isTitanPrivate(role)) return proceed();
    } catch (error) {
      bb.log.warn(`Could not resolve memory privacy for ${thread.id}: ${String(error)}`);
      // A failed placement read cannot distinguish a private chat from an unrelated one.
      const noPrivateBots = await team.listRoles()
        .then(roles => Promise.all(roles.map(isTitanPrivate)))
        .then(flags => !flags.some(Boolean), () => false);
      if (noPrivateBots && !role?.titanPrivate) return proceed();
      return { action: "reject", message: "BB couldn’t check bot privacy. Try sending again when the team is available." };
    }
    try {
      await confirmTitanOff(bb, thread.id);
      return proceed();
    } catch {
      return { action: "reject", message: "BB could not confirm memory saving is off for this private chat." };
    }
  });

  async function spawnRoleThread(
    role: Pick<RoleRecord, "name" | "titanPrivate">,
    request: Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0],
    privateRole?: boolean,
    beforeSend?: (threadId: string) => Promise<string | void>,
  ) {
    const botOff = await isTitanPrivate(role);
    const isPrivate = privateRole ?? botOff;
    return spawnPrivateThread(bb, request, {
      ...(isPrivate ? {
        pause: botOff
          ? (threadId: string) => confirmTitanOff(bb, threadId)
          : async (threadId: string) => {
            const created = await bb.sdk.threads.get({ threadId });
            if (!created.environmentId) throw new Error("Cannot identify the handoff destination environment.");
            const environment = await bb.sdk.environments.get({ environmentId: created.environmentId });
            if (!environment.hostId?.trim()) throw new Error("Cannot identify the handoff destination host.");
            await pauseTitan(threadId, environment.hostId);
          },
      } : {}),
      ...(beforeSend ? { beforeDispatch: beforeSend } : {}),
    });
  }
  registerChatMenuRpc(bb, { placements: async () => (await team.placements()).map });
  const isChiefChat = async (id: string) => (await placementFor(id))?.kind === "chief";
  async function prepareCoordinator(threadId: string) {
    const briefing = await chiefBriefing();
    const capture = await captureEnabled(bb, threadId);
    return {
      metadata: briefing.metadata,
      keepPrevious: true,
      spawn: (request: Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0]) => capture === true
        ? bb.sdk.threads.spawn(request)
        : spawnPrivateThread(bb, request, { pause: async (id) => { await pauseTitan(id); await setAlertLevel(id, "muted"); } }),
      async assign(nextId: string) {
        await markParentThread(nextId);
        await team.assign(nextId, "Chief", { create: false });
      },
      async committed(nextId: string) {
        const chain = await roleSwitch.conversation(nextId);
        const migration = await bb.storage.kv.get<{ rootId?: string }>(MIGRATION_MARK);
        // The old format can represent only the conversation that was migrated.
        if (chain && chain.rootId === migration?.rootId) {
          const segments = chain.segments;
          const [previous, next] = await Promise.all([threadId, nextId].map((id) => bb.sdk.threads.get({ threadId: id }).catch(() => null)));
          const segment = (id: string) => segments.find((entry) => entry.threadId === id);
          await mirrorChiefHistory(bb.storage.kv,
            { threadId, title: previous?.title ?? "", providerId: segment(threadId)?.providerId ?? previous?.providerId ?? null, model: segment(threadId)?.model ?? null },
            { threadId: nextId, title: next?.title ?? "", providerId: segment(nextId)?.providerId ?? next?.providerId ?? null, model: segment(nextId)?.model ?? null },
            Date.now()).catch((error: unknown) => bb.log.warn(`Chief history mirror: ${error instanceof Error ? error.message : "failed"}`));
        }
        // The resolver already follows the continuation of the selected home.
        if (await chiefThreadId() !== nextId) return;
        await team.setHome("Chief", nextId);
        await settings.experimental_set({ simpleModeChief: nextId });
        ++resolution;
        routingChief = nextId;
        bb.rpc.experimental_invalidate(["simple-mode", "parent-threads"]);
      },
    };
  }
  const prepareSwitch = registerBotAutomations(bb, { botOf: team.botOf });
  const roleSwitch = registerRoleSwitch(bb, {
    prepareSwitch,
    async prepareRole(threadId) {
      const placement = await placementFor(threadId);
      if (placement?.kind === "chief") return prepareCoordinator(threadId);
      if (placement?.kind !== "agent") {
        if ((await team.lineage()).optedOut.includes(threadId)) return { assign: (id: string) => team.optOut(id) };
        return null;
      }
      const record = await team.requireRole(placement.agent);
      const briefing = await roleBriefing(record);
      return {
        metadata: briefing.metadata,
        spawn: (request) => spawnRoleThread(record, request),
        async assign(nextId) {
          skillsDelivered.add(nextId);
          await team.assign(nextId, record.name, { create: false });
          // A task's linked continuation is still that task, never a main-chat candidate.
          const task = (await team.tasks())[threadId];
          if (task) await team.markTask(nextId, task, (await team.taskSources())[threadId], await team.assignment(threadId));
        },
      };
    },
    // "Where we are" notes. Chief chats keep them only while Titan confirms capture is on.
    shouldTrack: async (threadId) => {
      const placement = await placementFor(threadId);
      return placement?.kind === "agent" || (placement?.kind === "chief" && await captureEnabled(bb, threadId) === true);
    },
    // Open questions move to the new chat; only an answer being delivered right now blocks.
    busy: async (threadId) => {
      // Before the migration the Chief's older chats live only in chief:history; a new chain would leave them out.
      if (await isChiefChat(threadId) && (await bb.storage.kv.get<{ state?: string }>(MIGRATION_MARK))?.state !== "done") {
        return "Make the Chief a bot first: run `bb team chief migrate --apply`, then switch. Until then its older chats would drop out of its history.";
      }
      if (manualDecisions.list().decisions.some((decision) => decision.threadId === threadId && decision.state !== "open")) {
        return "An answer is pending in this chat. Wait for delivery. If it is unconfirmed, check the chat and select Mark handled before switching.";
      }
      // A parent's batch report follows the switch; a helper's must finish where the batch watches it.
      if (await batches.contains(threadId)) return "This chat is in a helper batch that hasn't reported yet. Wait for that update, then switch.";
      // A live task slip ties worker turns, pre-review gate, and review verdicts to this worker's thread ID.
      const workerChain = await roleChainIds(bb.storage.kv, threadId).catch(() => [threadId]);
      if (slips.forWorker(workerChain)) return "Finish or cancel this chat's open task slip before switching providers.";
      // Review verdicts and receipts authenticate the original writer's thread ID.
      if ((await reviews.managedReviewers()).has(threadId)) return "An independent reviewer must finish on its assigned provider.";
      const job = await reviews.get(threadId);
      return job && !job.delivered ? "Finish this chat's independent review before switching providers." : null;
    },
    moveQuestions: (from, to) => manualDecisions.moveThread(from, to),
    returnQuestions: (ids, to) => { manualDecisions.returnQuestions(ids, to); },
    moveSlips: (from, to) => slips.rebindOwner(from, to),
    returnSlips: (ids, to) => { slips.returnOwner(ids, to); },
  });
  const askChief = registerAskChiefRpc(bb, {
    sendBotMessage: handoffs.send,
    chiefThreadId,
    isChiefChat,
    roleFor: botOf,
  });
  registerContextPolicy(bb, {
    policy: async (threadId) => {
      if (await isChiefChat(threadId)) return "chief";
      return (await settings.get()).autoCompactBotChats
        && Boolean(briefings.read(await bb.sdk.threads.getPluginMetadata({ threadId })))
        && (await placementFor(threadId))?.kind === "agent" ? "bot" : null;
    },
  });

  /**
   * A stored main chat's active thread id, following linked model switches.
   * Null only when BB confirms it is archived, deleted, gone or no longer this role's.
   * When BB can't be reached the answer is unknown, so this throws: the saved
   * main chat is kept and no replacement is created.
   */
  /** The Chief's main chat followed to its latest part, when that part is still open. */
  async function liveCoordinatorHome(storedId: string): Promise<string | null> {
    const latest = await latestRoleSegment(bb.storage.kv, storedId);
    const thread = await existingThread(bb, latest).catch(() => {
      throw new TeamError("Couldn't check the Chief's main chat right now.", "home_unknown", "Nothing was created and your message wasn't sent. Try again in a moment.");
    });
    return thread && thread.archivedAt === null && thread.deletedAt === null ? latest : null;
  }

  async function liveHome(storedId: string, roleName: string): Promise<string | null> {
    const latest = await latestRoleSegment(bb.storage.kv, storedId);
    const unknown = () => new TeamError(`Couldn't check ${roleName}'s main chat right now.`, "home_unknown", "Nothing was created and your message wasn't sent. Try again in a moment.");
    const thread = await existingThread(bb, latest).catch(() => { throw unknown(); });
    if (!thread || thread.archivedAt !== null || thread.deletedAt !== null) return null;
    const placement = await placementFor(latest).catch(() => { throw unknown(); });
    return placement?.kind === "agent" && placement.agent === roleName ? latest : null;
  }

  bb.rpc.register(harnessAvailabilityContract, {
    async installedHarnesses() {
      const providers = await bb.sdk.providers.list();
      return { ids: providers.filter(p => p.available !== false).map(p => p.id) };
    },
  });

  // "Start chat" / "New chat" on a bot: the user's own thread in that role (role-chat.ts).
  bb.rpc.register(roleChatContract, {
    async startRoleChat({ role, request, kind = "task" }) {
      const chief = role === "Chief";
      const stored = chief ? await team.coordinatorRole() : await team.requireRole(role);
      const record = stored ?? await team.legacyChiefProfile();
      if (!request.input.some((part) => !part.visibility && (part.type !== "text" || part.text.trim()))) {
        throw new Error("Write a message to start the chat.");
      }
      const spawn = async () => {
        const briefing = await roleBriefing(record);
        const mode = await resolveProviderPermission(bb, request.providerId, request.permissionMode, composerPermissionRouting(request.environment));
        const thread = await spawnRoleThread(record, {
          ...request,
          permissionMode: mode,
          pluginMetadata: briefing.metadata,
        });
        if (!stored) await team.assignChiefChat(thread.id);
        else await team.assign(thread.id, record.name, { create: false });
        return thread.id;
      };
      if (record.isCoordinator) {
        const previous = await chiefThreadId();
        const threadId = await spawn();
        await markParentThread(threadId);
        // A legacy pin can own a whole model-switch history. Keep it intact.
        // The new chat is independently assigned, and the composer opens it directly.
        if (!stored && previous) return { threadId, role: record.name, kind };
        if (stored) await team.setHome(record.name, threadId);
        if (previous) await bb.storage.kv.set(AUTO_CHIEF, previous);
        await settings.experimental_set({ simpleModeChief: threadId });
        await refreshRoutingChief();
        bb.rpc.experimental_invalidate(["simple-mode", "team-roles", "role-continuations"]);
        return { threadId, role: record.name, kind };
      }
      if (kind === "task") {
        const threadId = await spawn();
        await team.markTask(threadId, { role: record.name, origin: null, createdAt: Date.now() }, "user");
        return { threadId, role: record.name, kind };
      }
      // One main chat per bot (team-store startHome serializes first sends).
      try {
        const threadId = await team.startHome(record.name, liveHome, spawn);
        return { threadId, role: record.name, kind };
      } catch (error) {
        if (error instanceof TeamError) throw new Error(`${error.message}${error.hint ? ` ${error.hint}` : ""}`);
        throw error;
      }
    },
  });

  bb.rpc.register(mentionsCompanionContract, {
    async getMentionsCompanionInstalled() {
      const { plugins } = await bb.sdk.plugins.list();
      return { installed: plugins.some((plugin) => plugin.id === MENTIONS_COMPANION.pluginId) };
    },
  });

  type TeamSnapshot = Awaited<ReturnType<typeof team.placements>>;
  async function mentionSourceRole(threadId: string, snapshot?: TeamSnapshot) {
    const { map, lineage } = snapshot ?? await team.placements(undefined, undefined, threadId);
    // Explicit removal takes precedence over a chat's original metadata.
    if (lineage.optedOut.includes(threadId)) return undefined;
    const placement = map.get(threadId);
    if (placement?.kind === "chief") return null;
    if (placement?.kind === "agent") return placement.agent;
    if (lineage.frozen[threadId]) return undefined;
    const metadata = roleMetadata.safeParse(await bb.sdk.threads.getPluginMetadata({ threadId }));
    return metadata.success ? metadata.data.roleName : undefined;
  }
  async function mentionSourcePrivate(threadId: string, snapshot?: TeamSnapshot) {
    try {
      const sourceRole = await mentionSourceRole(threadId, snapshot);
      if (sourceRole === undefined) return "unassigned" as const;
      if (typeof sourceRole === "string") {
        const role = snapshot
          ? snapshot.records.find(bot => bot.name.toLocaleLowerCase() === sourceRole.trim().toLocaleLowerCase())
          : await team.findRole(sourceRole);
        if (!role) return "unassigned" as const;
        if (await isTitanPrivate(role)) return true;
      }
      const enabled = await captureEnabled(bb, threadId);
      return enabled === null ? null : !enabled;
    } catch {
      return null;
    }
  }
  const visibleBots = async () => qa.visibleRoles(await team.listRoles());
  registerSavedTeams(bb, visibleBots);
  const botMentions = registerBotMentions(bb, {
    roles: visibleBots,
    sourceRole: mentionSourceRole,
    isPrivateSource: mentionSourcePrivate,
    resultPrivacy() {
      // Share assignments only within this read. Every dispatch takes fresh checks.
      let snapshot: Promise<TeamSnapshot> | undefined;
      return async id => mentionSourcePrivate(id, await (snapshot ??= team.placements()));
    },
    isPrivateRole: isTitanPrivate,
    async spawn(input) {
      const privateHandoff = await mentionSourcePrivate(input.parentThreadId) !== false;
      return spawnIntoRole({
        ...input,
        privateHandoff,
        recheckSourcePrivate: async () => await mentionSourcePrivate(input.parentThreadId) !== false,
        parentNotifications: "auto",
      });
    },
  });

  // ---- The Chief as a bot: switch, history, pin and the one-time migration. ----
  const questionMover = { openIds: manualDecisions.openIds, move: manualDecisions.moveIds, elsewhere: manualDecisions.elsewhere };
  async function migrationPlan() {
    const pinnedChief = (await settings.get()).simpleModeChief.trim() || (await chiefThreadId().catch(() => null)) || "";
    return planCoordinatorMigration(bb.storage.kv, {
      pinnedChief,
      now: Date.now(),
      liveThread: async (id) => {
        const thread = await bb.sdk.threads.get({ threadId: id }).catch(() => null);
        if (!thread) return null;
        const execution = await bb.sdk.threads.defaultExecutionOptions({ threadId: id }).catch(() => null);
        return { providerId: thread.providerId, model: execution?.model ?? null, archivedAt: thread.archivedAt, deletedAt: thread.deletedAt };
      },
    });
  }
  const describePlan = (plan: Awaited<ReturnType<typeof migrationPlan>>) => plan.status !== "planned"
    ? plan.status === "already-migrated" ? "Chief is already a bot."
      : plan.status === "interrupted" ? `An earlier ${plan.stage} stopped halfway. Run \`bb team chief migrate --undo\`${plan.stage === "apply" ? ", then apply again" : " to finish it"}.`
        : "No pinned Chief, so there is nothing to move."
    : `Chief becomes a bot: ${Math.max(plan.segments.length, 1)} chat${plan.segments.length === 1 ? "" : "s"} linked in order, ${plan.writes.length + 1} writes, nothing deleted.${plan.note ? ` ${plan.note}` : ""}`;
  const coordinator: CoordinatorControls = {
    async switchModel({ threadId, providerId, model, reasoningLevel }) {
      const current = threadId && await isChiefChat(threadId) ? threadId : await chiefThreadId();
      if (!current) throw new TeamError("There's no Chief yet.", "no_chief", "Start one from the sidebar first.");
      const target = model ?? (await bb.sdk.threads.defaultExecutionOptions({ threadId: current }).catch(() => null))?.model;
      if (!target) throw new TeamError("Pick a model to switch to.", "missing_target", "Pass --model with --provider.");
      const result = await roleSwitch.switchRoleModel({ threadId: current, providerId, model: target, ...(reasoningLevel ? { reasoningLevel } : {}) });
      return { chiefThreadId: result.threadId, previousChiefThreadId: current, inPlace: result.threadId === current };
    },
    async history() {
      const current = await chiefThreadId();
      if (!current) return { current: null, chain: [] };
      const chain = await roleSwitch.conversation(current);
      if (chain) return { current, chain: chain.segments.map(({ threadId, providerId, model }) => ({ threadId, providerId, model })) };
      // Not migrated yet: show the chain the migration would link, so nothing looks lost meanwhile.
      if (!await team.coordinatorRole()) {
        const plan = await migrationPlan().catch(() => null);
        if (plan?.status === "planned" && plan.segments.length > 1 && plan.segments.at(-1)?.threadId === current) {
          return { current, chain: plan.segments.map(({ threadId, providerId, model }) => ({ threadId, providerId, model })) };
        }
      }
      const [thread, execution] = await Promise.all([bb.sdk.threads.get({ threadId: current }), bb.sdk.threads.defaultExecutionOptions({ threadId: current }).catch(() => null)]);
      return { current, chain: [{ threadId: current, providerId: thread.providerId, model: execution?.model ?? null }] };
    },
    async set(threadId) {
      if (await team.coordinatorRole()) await team.setHome("Chief", threadId);
      await settings.experimental_set({ simpleModeChief: threadId ?? "" });
      await refreshRoutingChief();
      bb.rpc.experimental_invalidate(["simple-mode", "role-continuations"]);
    },
    async migrate(mode) {
      const changedKeys = ["simple-mode", "team-roles", "role-continuations", "chief-look", "chief-color"];
      if (mode === "undo") {
        // Moved questions go back to the chats they came from, then only the keys the migration created go.
        const mark = await bb.storage.kv.get<{ pinnedChief?: string }>(MIGRATION_MARK);
        const original = mark?.pinnedChief ? await latestRoleSegment(bb.storage.kv, mark.pinnedChief) : null;
        const undone = await rollbackCoordinatorMigration(bb.storage.kv, questionMover).catch((error: unknown) => {
          if (error instanceof MigrationUndoBlocked) throw new TeamError(error.message, "undo_blocked", "Check the current Chief chat for unanswered questions or unconfirmed answers, then run `bb team chief migrate --undo` again.");
          throw error;
        });
        if (undone && original && (await settings.get()).simpleModeChief !== original) {
          await settings.experimental_set({ simpleModeChief: original });
        }
        await refreshRoutingChief();
        bb.rpc.experimental_invalidate(changedKeys);
        return { ok: true, undone, summary: undone ? "Undone. The keys the migration created are gone and moved questions are back; everything else is as it was." : "Nothing to undo." };
      }
      const plan = await migrationPlan();
      const summary = describePlan(plan);
      if (mode === "dry-run" || plan.status !== "planned") return { ok: true, applied: false, ...plan, summary };
      const movedQuestions = await applyCoordinatorMigration(bb.storage.kv, plan, questionMover) ?? 0;
      await refreshRoutingChief();
      bb.rpc.experimental_invalidate(changedKeys);
      return { ok: true, applied: true, ...plan, movedQuestions, summary: `Done. ${summary}${movedQuestions ? ` ${movedQuestions} open question${movedQuestions === 1 ? "" : "s"} moved to the current Chief.` : ""}` };
    },
  };
  const openWork = registerOpenWork(bb, {
    slips,
    team,
    chiefThreadId,
    isTitanPrivate,
    verification,
    reviews,
    manualDecisions,
  });

  // ---- Phase 3: Task slips, pre-review gate, drain, and workflow loops ----
  async function listVisibleSlips(openOnly: boolean, caller: { threadId?: string | null; projectId?: string | null }): Promise<TaskSlip[]> {
    const all = slips.list(openOnly);
    if (!all.length) return [];
    let callerProjectId: string | null = caller.projectId ?? null;
    if (caller.threadId) {
      const callerThread = await bb.sdk.threads.get({ threadId: caller.threadId }).catch(() => null);
      if (!callerThread || callerThread.deletedAt) return [];
      callerProjectId = callerThread.projectId;
    }
    const [callerChainList, teamSnapshot, reviewers] = await Promise.all([
      caller.threadId ? threadChain(caller.threadId) : Promise.resolve([]),
      team.placements().catch(() => null),
      reviews.managedReviewers().catch(() => new Set<string>()),
    ]);
    if (!teamSnapshot) return [];
    const callerChain = new Set(callerChainList);
    if (caller.threadId) callerChain.add(caller.threadId);
    const callerChief = caller.threadId ? teamSnapshot.chiefChats.get(caller.threadId)?.at(-1) : null;
    const isChiefCaller = Boolean(caller.threadId && callerChief && (caller.threadId === callerChief ||
      (await captureEnabled(bb, callerChief).catch(() => false) &&
        await captureEnabled(bb, caller.threadId).catch(() => false))));
    const optedOut = new Set(teamSnapshot.lineage.optedOut);
    const roleByName = new Map(teamSnapshot.records.map((r) => [r.name, r]));
    const threadCache = new Map<string, Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["get"]>> | null>();
    const getThread = async (id: string) => {
      if (threadCache.has(id)) return threadCache.get(id) ?? null;
      const row = await bb.sdk.threads.get({ threadId: id }).catch(() => null);
      threadCache.set(id, row);
      return row;
    };
    const isThreadPrivate = async (id: string) => {
      if (optedOut.has(id) || reviewers.has(id)) return true;
      const placement = teamSnapshot.map.get(id);
      if (placement?.kind === "agent") {
        const role = roleByName.get(placement.agent);
        if (!role || await isTitanPrivate(role).catch(() => true)) return true;
      }
      return false;
    };
    const visible: TaskSlip[] = [];
    for (const slip of all) {
      if (callerProjectId) {
        const owner = await getThread(slip.ownerThread);
        if (!owner || owner.deletedAt || owner.projectId !== callerProjectId) continue;
      }
      if (caller.threadId) {
        const ownsOrAssigned = callerChain.has(slip.ownerThread) || (!!slip.workerThread && callerChain.has(slip.workerThread));
        if (!ownsOrAssigned) {
          if (!isChiefCaller || teamSnapshot.map.get(slip.ownerThread)?.kind === "chief") continue;
          if (await isThreadPrivate(slip.ownerThread)) continue;
          if (slip.workerThread && await isThreadPrivate(slip.workerThread)) continue;
          if (await owningChief(bb, teamSnapshot.chiefChats, slip.ownerThread).catch(() => null) !== callerChief) continue;
        }
      } else {
        if (await isThreadPrivate(slip.ownerThread)) continue;
        if (slip.workerThread && await isThreadPrivate(slip.workerThread)) continue;
      }
      visible.push(slip);
    }
    return visible;
  }

  async function authorizeSlipAccess(slip: TaskSlip, callerThreadId: string) {
    if (!callerThreadId) throw new TeamError("Run this command from the owning thread.", "missing_caller");
    if (!sameSlipActor(callerThreadId, slip.ownerThread)) throw new Error("Wrong caller.");
    const [callerThread, ownerThread] = await Promise.all([
      bb.sdk.threads.get({ threadId: callerThreadId }).catch(() => null),
      bb.sdk.threads.get({ threadId: slip.ownerThread }).catch(() => null),
    ]);
    if (!callerThread || callerThread.deletedAt || !ownerThread || ownerThread.deletedAt) {
      throw new TeamError("Couldn't verify the owning chat for this task slip.", "slip_forbidden");
    }
    if (callerThread.projectId !== ownerThread.projectId) {
      throw new TeamError("This task slip belongs to another project.", "wrong_project");
    }
    return { callerThread };
  }

  async function reconcileAndContinueSlip(
    slipId: string,
    opts: {
      mode: "resume" | "start";
      deadline?: number;
      worker?: string;
      role?: string;
      kind?: TaskSlip["kind"];
      meta?: CodeLaunchMeta;
    },
  ): Promise<TaskSlip> {
    const callerId = currentCaller();
    const slip = slips.get(slipId);
    const expectedState = opts.mode === "resume" ? "blocked" : "open";
    if (slip.state !== expectedState) throw new Error("Invalid slip transition.");
    const { callerThread } = await authorizeSlipAccess(slip, callerId);
    if (opts.mode === "resume" && slip.workerThread) {
      const boundChain = new Set(await threadChain(slip.workerThread));
      if (opts.worker && !boundChain.has(opts.worker)) {
        throw new TeamError("This slip already has an assigned worker.", "worker_already_bound");
      }
      if (opts.role && opts.role !== slip.role) {
        throw new TeamError("This slip already has an assigned worker.", "worker_already_bound");
      }
      if (opts.kind && opts.kind !== slip.kind) {
        throw new TeamError("This slip already has an assigned worker.", "worker_already_bound");
      }
      return slips.resume({ id: slip.id, version: slip.version }, opts.deadline!);
    }

    const [teamSnapshot, reviewers, ownerChainList, callerChainList] = await Promise.all([
      team.placements(),
      reviews.managedReviewers().catch(() => new Set<string>()),
      threadChain(slip.ownerThread),
      threadChain(callerId),
    ]);
    const optedOut = new Set(teamSnapshot.lineage.optedOut);
    const ownerChain = new Set(ownerChainList);
    const callerChain = new Set(callerChainList);
    ownerChain.add(slip.ownerThread);
    callerChain.add(callerId);

    const isExcludedWorker = async (workerId: string, row: { parentNotifications?: string | null }) =>
      optedOut.has(workerId) || reviewers.has(workerId) || row.parentNotifications === "off";
    const isScopedWorker = (workerId: string, row: { parentThreadId?: string | null }) => {
      const placement = teamSnapshot.map.get(workerId);
      const parentInScope = Boolean(row.parentThreadId && ownerChain.has(row.parentThreadId));
      return parentInScope || placement?.kind === "agent" || placement?.kind === "chief-helper";
    };

    const requiredKind = slip.kind !== "plain" ? slip.kind : undefined;
    const shouldReconcileExisting = Boolean(opts.worker);

    if (shouldReconcileExisting) {
      const targetWorkerId = opts.worker!;
      const workerRow = await bb.sdk.threads.get({ threadId: targetWorkerId }).catch(() => null);
      if (!workerRow || workerRow.deletedAt || workerRow.archivedAt || workerRow.projectId !== callerThread.projectId) {
        throw new TeamError("Worker thread isn't available in this project.", "worker_unavailable");
      }
      if (callerChain.has(targetWorkerId) || ownerChain.has(targetWorkerId)) {
        throw new TeamError("The owning chat cannot be assigned as its own worker.", "invalid_worker");
      }
      if (await isExcludedWorker(targetWorkerId, workerRow)) {
        throw new TeamError("That thread cannot be assigned as a task-slip worker.", "invalid_worker");
      }
      const placement = teamSnapshot.map.get(targetWorkerId);
      if (!isScopedWorker(targetWorkerId, workerRow)) {
        throw new TeamError("That thread isn't an authorized worker for this owner.", "invalid_worker");
      }
      const boundWorker = await latestRoleSegment(bb.storage.kv, targetWorkerId).catch(() => targetWorkerId);
      const boundWorkerChain = await threadChain(boundWorker);
      if (slips.forWorker(boundWorkerChain)) {
        throw new TeamError("That worker already has an active task slip.", "worker_busy");
      }
      const [revJob, verJob] = await Promise.all([
        reviews.get(targetWorkerId).then((r) => r ?? (boundWorker !== targetWorkerId ? reviews.get(boundWorker) : null)),
        verification.getJob(targetWorkerId).then((v) => v ?? (boundWorker !== targetWorkerId ? verification.getJob(boundWorker) : null)),
      ]);
      if (revJob && verJob && revJob.kind !== "code") {
        throw new TeamError(`Worker ${boundWorker} has a conflicting ${revJob.kind} review record for a code verification job.`, "review_required");
      }
      const detectedKind: TaskSlip["kind"] | undefined = verJob || revJob?.kind === "code" ? "code" : revJob?.kind;
      const resolvedKind: TaskSlip["kind"] = opts.kind ?? requiredKind ?? detectedKind ?? slip.kind;
      if (requiredKind && resolvedKind !== requiredKind) {
        throw new TeamError(`Match the original ${requiredKind} review requirement.`, "review_required");
      }
      if (detectedKind && resolvedKind !== detectedKind) {
        throw new TeamError(
          requiredKind && requiredKind !== detectedKind
            ? `Worker ${boundWorker} already has a ${detectedKind} review requirement; match the original ${requiredKind} review requirement.`
            : `Worker ${boundWorker} already has a ${detectedKind} review requirement.`,
          "review_required",
        );
      }
      if (resolvedKind === "code" && !verJob) {
        if (opts.meta?.verificationTarget) {
          if (!revJob) await reviews.register(boundWorker, "code", slip.ownerThread, true, true, opts.meta.model, true);
          await verification.register(boundWorker, opts.meta.verificationTarget, true);
        } else if (!revJob) {
          throw new TeamError("Reconciling a code slip without an existing verification job requires --verify-* target fields.", "verification_target_required");
        }
      } else if ((resolvedKind === "paper" || resolvedKind === "outreach") && !revJob) {
        await reviews.register(boundWorker, resolvedKind, slip.ownerThread, true, true, opts.meta?.model, true);
      }
      const resolvedRole = opts.role ?? (placement?.kind === "agent" ? placement.agent : slip.role);
      if (opts.mode === "resume") {
        return slips.resume({ id: slip.id, version: slip.version }, opts.deadline!, {
          worker: boundWorker, role: resolvedRole, kind: resolvedKind,
        });
      }
      return slips.start({ id: slip.id, version: slip.version }, boundWorker, {
        role: resolvedRole, kind: resolvedKind, ...(opts.deadline !== undefined ? { deadline: opts.deadline } : {}),
      });
    }

    if (!opts.role) {
      throw new TeamError(
        "No live worker to reconcile. Pass --worker <thread-id> to attach an existing worker, or --role <bot> to start one.",
        "worker_required",
      );
    }

    const drainUntil = await bb.storage.kv.get<number>("drain:until").catch(() => undefined);
    if (typeof drainUntil === "number" && drainUntil > Date.now()) {
      throw new TeamError("Team drain is active. Wait for drain to finish before starting a new worker.", "drain_active");
    }
    if ((await bb.sdk.threads.interactions.list({ threadId: callerId }).catch(() => [])).some((i) => i.status === "pending")) {
      throw new TeamError("Resolve pending approvals or questions before starting a new worker.", "pending_interaction_hold");
    }
    const resolvedKind: TaskSlip["kind"] = opts.kind ?? requiredKind ?? slip.kind;
    if (requiredKind && resolvedKind !== requiredKind) {
      throw new TeamError(`Match the original ${requiredKind} review requirement.`, "review_required");
    }
    if (resolvedKind === "code" && !opts.meta?.verificationTarget) {
      throw new TeamError("Starting a code slip requires --verify-provider, --verify-bot, --verify-host, --verify-plugin and --verify-install.", "verification_target_required");
    }
    const now = Date.now();
    if (opts.mode === "resume") {
      if (!Number.isSafeInteger(opts.deadline) || opts.deadline! <= now || opts.deadline === slip.deadline) {
        throw new Error("Choose a new future deadline.");
      }
    } else if (opts.deadline !== undefined && (!Number.isSafeInteger(opts.deadline) || opts.deadline <= now)) {
      throw new Error("A future deadline is required.");
    }
    const meta: CodeLaunchMeta = { projectId: callerThread.projectId, ...opts.meta };
    return codeLaunchContext.run(meta, async () => {
      const worker = await reserveNamedBotForSlip({ ...slip, role: opts.role!, kind: resolvedKind });
      const bound = opts.mode === "resume"
        ? slips.resume({ id: slip.id, version: slip.version }, opts.deadline!, { worker, role: opts.role!, kind: resolvedKind })
        : slips.start({ id: slip.id, version: slip.version }, worker, {
          role: opts.role!, kind: resolvedKind, ...(opts.deadline !== undefined ? { deadline: opts.deadline } : {}),
        });
      if (bound.state === "working") {
        try { await dispatchNamedBotForSlip(bound); }
        catch {
          const current = slips.get(bound.id);
          if (current.state === "working" && current.version === bound.version) {
            const blocked = slips.blockForWorker(worker, "Check worker dispatch.");
            await notifySlipBlocked(blocked);
          }
          return slips.get(bound.id);
        }
      }
      return bound;
    });
  }

  async function resumeSlip(
    slipId: string,
    opts: { deadline: number; worker?: string; role?: string; kind?: TaskSlip["kind"]; meta?: CodeLaunchMeta },
  ): Promise<TaskSlip> {
    return reconcileAndContinueSlip(slipId, { mode: "resume", ...opts });
  }

  async function startExistingSlip(
    slipId: string,
    opts: { deadline?: number; worker?: string; role?: string; kind?: TaskSlip["kind"]; meta?: CodeLaunchMeta },
  ): Promise<TaskSlip> {
    return reconcileAndContinueSlip(slipId, { mode: "start", ...opts });
  }

  async function finishSlip(slipId: string, proofInput: string | readonly string[]): Promise<TaskSlip> {
    const callerId = currentCaller();
    const slip = slips.get(slipId);
    if (slip.state !== "working" || !slip.workerThread) {
      throw new TeamError("Only a working slip with a bound worker can be finished.", "invalid_slip_state");
    }
    await authorizeSlipAccess(slip, callerId);
    const proofs = (Array.isArray(proofInput) ? proofInput : [proofInput]).map((item) => item.trim()).filter(Boolean);
    if (!proofs.length) {
      throw new TeamError("Supply concrete proof before finishing this slip.", "proof_required");
    }
    const workerId = await latestRoleSegment(bb.storage.kv, slip.workerThread).catch(() => slip.workerThread!);
    const workerThread = await bb.sdk.threads.get({ threadId: workerId }).catch(() => null);
    if (!workerThread || workerThread.deletedAt) {
      throw new TeamError("Bound worker thread is unavailable.", "worker_unavailable");
    }
    if (workerThread.status === "active" || workerThread.status === "starting" || workerThread.runtime?.displayStatus === "active") {
      throw new TeamError("Wait for the worker to finish before completing this slip.", "worker_active");
    }
    if (workerThread.status === "error") {
      throw new TeamError("The bound worker failed. Reconcile or cancel instead of finishing.", "worker_failed");
    }
    if (workerThread.queuedMessageCount) {
      throw new TeamError("The bound worker still has queued messages.", "worker_busy");
    }
    if ((await bb.sdk.threads.interactions.list({ threadId: workerId }).catch(() => [])).some((i) => i.status === "pending")) {
      throw new TeamError("Resolve pending worker approvals or questions before finishing.", "worker_pending_interaction");
    }
    const [primaryRev, latestRev, primaryVer, latestVer] = await Promise.all([
      reviews.get(slip.workerThread).catch(() => null),
      workerId !== slip.workerThread ? reviews.get(workerId).catch(() => null) : Promise.resolve(null),
      verification.getJob(slip.workerThread).catch(() => null),
      workerId !== slip.workerThread ? verification.getJob(workerId).catch(() => null) : Promise.resolve(null),
    ]);
    const reviewJob = primaryRev ?? latestRev;
    const reviewThreadId = primaryRev ? slip.workerThread : workerId;
    const verJob = primaryVer ?? latestVer;
    const verThreadId = primaryVer ? slip.workerThread : workerId;
    const proofDetail = proofs.length === 1 ? proofs[0]! : JSON.stringify(proofs);
    if (slip.kind !== "plain" || reviewJob || verJob) {
      if (reviewJob?.stage !== "passed" || await reviews.ready(reviewThreadId) !== true) {
        throw new TeamError("Independent review must pass before finishing this slip.", "review_required");
      }
      if (slip.kind === "code" || verJob) {
        const verStatus = await verification.status(verThreadId);
        if (verStatus !== "local" && verStatus !== "live") {
          throw new TeamError("A verification receipt is required before finishing this code slip.", "verification_required");
        }
      }
      return slips.finishReviewed({ id: slip.id, version: slip.version }, proofDetail);
    }
    return slips.finish({ id: slip.id, version: slip.version }, proofDetail);
  }

  async function cancelSlip(slipId: string): Promise<{ slip: TaskSlip; workerStopped: boolean }> {
    const callerId = currentCaller();
    const existing = slips.get(slipId);
    await authorizeSlipAccess(existing, callerId);
    const slip = slips.cancel({ id: existing.id, version: existing.version });
    let workerStopped = false;
    if (slip.workerThread) {
      try {
        const targetWorker = await latestRoleSegment(bb.storage.kv, slip.workerThread).catch(() => slip.workerThread!);
        const thread = await bb.sdk.threads.get({ threadId: targetWorker });
        if (thread.status === "active" || thread.status === "starting") {
          await bb.sdk.threads.stop({ threadId: targetWorker });
          workerStopped = true;
        }
      } catch { /* Best effort; slip is already cancelled. */ }
    }
    return { slip, workerStopped };
  }

  type SlipReservation = {
    threadId: string; setup: string; prompt: string;
    base?: string; files?: string[]; cwd?: string; dispatched?: boolean;
  };
  const slipReservationKey = (slipId: string) => `slip-reservation:${slipId}`;
  async function reserveNamedBotForSlip(slip: TaskSlip): Promise<string> {
    const existingReservation = await bb.storage.kv.get<SlipReservation>(slipReservationKey(slip.id));
    if (existingReservation?.threadId) return existingReservation.threadId;
    const meta = codeLaunchContext.getStore() ?? {};
    const existing = await team.findRole(slip.role);
    if (!existing && !meta.create) await team.requireRole(slip.role);
    if (existing?.isCoordinator) throw new TeamError("Chief can’t be spawned as a helper.", "coordinator_role", "Start a new chat on the Chief page.");
    const parentThreadId = meta.parentThreadId === undefined ? slip.ownerThread : meta.parentThreadId;
    const projectId = await taskProject(meta.projectId, parentThreadId);
    const defaults = meta.providerId || meta.model || existing?.execution?.providerId ? null : await automaticAssignment(bb, { projectId, askedBy: currentCaller() || slip.ownerThread });
    const providerId = meta.providerId ?? existing?.execution?.providerId ?? defaults?.providerId;
    const model = meta.model ?? (providerId === existing?.execution?.providerId ? existing?.execution?.model : undefined) ?? defaults?.model;
    const reasoningLevel = meta.reasoningLevel ?? defaults?.reasoningLevel;
    const projectProvider = providerId ? null : await Promise.resolve()
      .then(() => bb.sdk.projects.defaultExecutionOptions({ projectId }))
      .catch(() => null);
    const targetProvider = providerId ?? projectProvider?.providerId;
    if (meta.permissionMode && !targetProvider) {
      throw new TeamError("Couldn't determine which provider should use the requested permission mode.", "no_provider", "Pass --provider when you set --permission-mode.");
    }
    const mode = targetProvider && meta.permissionMode
      ? await resolveProviderPermission(bb, targetProvider, meta.permissionMode ?? projectProvider?.permissionMode, await projectPermissionRouting(bb, projectId))
      : undefined;
    const roleName = existing?.name ?? slip.role;
    const record = existing ?? { name: roleName, description: "" };
    const briefing = await roleBriefing(record);
    const latest = await team.findRole(roleName).catch(() => null);
    const privateRole = (!latest && !meta.create) ? true : await isTitanPrivate(latest ?? record);
    const setup = privateRole ? "BB is preparing this private chat. Wait for the next message." : "BB is preparing this chat. Wait for the next message.";
    const parentNotifications = privateRole
      ? "off" as const
      : slip.kind === "code"
        ? (meta.parentNotifications === "off" ? "off" as const : "stuck" as const)
        : meta.parentNotifications;
    const thread = await bb.sdk.threads.spawn({
      projectId,
      environment: { type: "project-default" },
      pluginMetadata: briefing.metadata,
      ...(meta.title ? { title: meta.title } : { title: slip.outcome.slice(0, 80) }),
      ...(providerId ? { providerId } : {}),
      ...(model ? { model } : {}),
      ...(reasoningLevel ? { reasoningLevel } : {}),
      ...(mode ? { permissionMode: mode } : {}),
      executionInputSources: {
        ...(mode ? { permissionMode: "explicit" } : {}),
        ...(providerId ? { providerId: "explicit" } : {}),
        ...(model ? { model: "explicit" } : {}),
        ...(reasoningLevel ? { reasoningLevel: "explicit" } : {}),
      },
      ...(parentThreadId ? { parentThreadId } : {}),
      ...(parentNotifications ? { parentNotifications } : {}),
      input: [{ type: "text", mentions: [], visibility: "agent-only", text: setup }],
      sendAt: Date.now() + 24 * 60 * 60 * 1000,
    });
    try {
      if (privateRole) {
        await confirmTitanOff(bb, thread.id);
      }
      if (slip.kind === "code" || slip.kind === "paper" || slip.kind === "outreach") {
        await reviews.register(thread.id, slip.kind, parentThreadId ?? null, meta.parentNotifications !== "stuck" && meta.parentNotifications !== "off" && !privateRole, meta.parentNotifications !== "off" && !privateRole, model, meta.parentNotifications !== "off");
        if (slip.kind === "code" && meta.verificationTarget) await verification.register(thread.id, meta.verificationTarget, true);
      }
      skillsDelivered.add(thread.id);
      const assigned = await team.assign(thread.id, existing?.name ?? slip.role, { create: meta.create ?? false, spawned: true });
      const route = await team.assignedBy(slip.ownerThread, assigned, "Assigned").catch(() => undefined);
      await team.markTask(thread.id, { role: assigned.name, origin: parentThreadId ?? null, createdAt: Date.now() }, "team", route);
      const basePrompt = meta.prompt?.trim() || [
        `The user's exact words: ${slip.userWords}`,
        `Outcome: ${slip.outcome}`,
        `Finish checks:\n${slip.checks.map((c) => `- ${c}`).join("\n")}`,
      ].join("\n\n");
      const prompt = slip.kind === "code"
        ? `${basePrompt}\n\nTask slip: ${slip.id}. When your changes are committed, run \`bb team complete --base <git-base> --json\` from this thread to run the deterministic pre-review gate, record local verification, and submit the managed review packet. Independent review starts automatically once you are idle. Do not claim completion until review clears.`
        : `${basePrompt}\n\nTask slip: ${slip.id}.${slip.kind === "paper" || slip.kind === "outreach" ? `\n\n${reviewInstructions(thread.id)}` : ""}`;
      await bb.storage.kv.set(slipReservationKey(slip.id), {
        threadId: thread.id,
        setup,
        prompt: privateRole ? prompt : (await memoryPrefix(assigned.name, prompt)) + prompt,
        ...(meta.base ? { base: meta.base } : {}),
        ...(meta.files?.length ? { files: meta.files } : {}),
        ...(meta.cwd ? { cwd: meta.cwd } : {}),
      } satisfies SlipReservation);
      return thread.id;
    } catch (error) {
      await bb.sdk.threads.archive({ threadId: thread.id }).catch(() => undefined);
      throw error;
    }
  }
  async function dispatchNamedBotForSlip(slip: TaskSlip): Promise<void> {
    const workerId = slip.workerThread;
    if (!workerId) throw new Error("No worker bound to this slip.");
    const reservation = await bb.storage.kv.get<SlipReservation>(slipReservationKey(slip.id));
    if (!reservation || reservation.threadId !== workerId) throw new Error("Missing worker reservation for slip.");
    if (reservation.dispatched) return;
    const queued = await bb.sdk.threads.queuedMessages.list({ threadId: workerId });
    const placeholder = queued.find((entry) => entry.content.some((part) => part.type === "text" && part.text === reservation.setup));
    if (!placeholder) throw new Error("BB could not prepare the first message for this worker chat.");
    await bb.sdk.threads.queuedMessages.update({
      threadId: workerId,
      queuedMessageId: placeholder.id,
      expectedUpdatedAt: placeholder.updatedAt,
      input: [{ type: "text", text: reservation.prompt, mentions: [] }],
    });
    await bb.sdk.threads.queuedMessages.send({ threadId: workerId, queuedMessageId: placeholder.id, mode: "auto" });
    await bb.storage.kv.set(slipReservationKey(slip.id), { ...reservation, dispatched: true });
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const recipeDir = existsSync(join(here, "loop-recipes")) ? join(here, "loop-recipes") : resolvePath(here, "..", "loop-recipes");
  function resolveBbCli() {
    if (process.env.BB_CLI?.trim()) return process.env.BB_CLI.trim();
    const bundled = "/Applications/bb.app/Contents/Resources/app.asar.unpacked/node_modules/bb-app/host-daemon/dist/bb";
    return existsSync(bundled) ? bundled : "bb";
  }
  function runBbWorkflowsCli(args: string[], ctx: { threadId: string | null; projectId?: string; cwd?: string }): Promise<string> {
    return new Promise((done, fail) => {
      let loopback: string | undefined;
      try { loopback = bb.server.loopbackBaseUrl; } catch { loopback = undefined; }
      execFile(resolveBbCli(), args, {
        cwd: ctx.cwd || process.cwd(),
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
        env: {
          ...process.env,
          ...(loopback ? { BB_SERVER_URL: loopback } : {}),
          ...(ctx.threadId ? { BB_THREAD_ID: ctx.threadId } : {}),
          ...(ctx.projectId ? { BB_PROJECT_ID: ctx.projectId } : {}),
        },
      }, (error, stdout, stderr) => {
        if (error) fail(new Error(stderr?.trim() || stdout?.trim() || error.message));
        else done(stdout);
      });
    });
  }
  async function requireWorkflowsEnabled() {
    const { plugins } = await bb.sdk.plugins.list();
    const wf = plugins.find((plugin) => plugin.id === "workflows");
    if (!wf || !wf.enabled || wf.status !== "running") {
      throw new Error("The workflows plugin is not enabled. Enable it first with `bb plugin enable workflows`.");
    }
  }
  const loops = createWorkflowLoops({
    recipeDir,
    requireRole: (name) => team.requireRole(name),
    roleBriefing: async (role) => ({ text: (await roleBriefing(role)).text }),
    async automaticExecution() {
      // A workflow's workers run in the environment of the chat that starts it.
      const threadId = callerContext.getStore()?.threadId;
      const thread = threadId ? await Promise.resolve().then(() => bb.sdk.threads.get({ threadId })).catch(() => null) : null;
      // Without that environment any answer would be about another machine, so the workers inherit the chat's provider.
      if (threadId && !thread?.environmentId) return null;
      const pick = await automaticAssignment(bb, { projectId: thread?.projectId ?? workflowRunContext.getStore()?.projectId, environmentId: thread?.environmentId ?? undefined });
      return pick?.model ? pick : null;
    },
    async validate(script) {
      const wfCtx = { threadId: callerContext.getStore()?.threadId ?? null, ...workflowRunContext.getStore() };
      if (pluginOptions.workflowRunner) return pluginOptions.workflowRunner.validate(script, wfCtx);
      await requireWorkflowsEnabled();
      const raw = await runBbWorkflowsCli(["workflows", "validate", "--script", script, "--json"], wfCtx);
      const parsed = JSON.parse(raw) as { valid?: boolean };
      return parsed.valid === true;
    },
    async run(script, args) {
      const wfCtx = { threadId: callerContext.getStore()?.threadId ?? null, ...workflowRunContext.getStore() };
      if (pluginOptions.workflowRunner) return pluginOptions.workflowRunner.run(script, args, wfCtx);
      await requireWorkflowsEnabled();
      const raw = await runBbWorkflowsCli(["workflows", "run", "--script", script, "--args", JSON.stringify(args), "--json"], wfCtx);
      return JSON.parse(raw);
    },
    slips,
    reserveNamedCodeBot: reserveNamedBotForSlip,
    dispatchNamedCodeBot: dispatchNamedBotForSlip,
    async gate(slip, signal) {
      const workerId = slip.workerThread;
      if (!workerId) throw new Error("No worker bound to slip.");
      const meta = completeContext.getStore() ?? {};
      const reservation = await bb.storage.kv.get<SlipReservation>(slipReservationKey(slip.id));
      const { path, hostId, mainHostId } = meta.place ?? await gatePlace(workerId);
      const picture = await reflexes.allowed(workerId, "picture") && await reflexes.allowed(slip.ownerThread, "picture") ? {
        path: meta.picture, reason: meta.reason, since: slip.createdAt, job: slip.id,
        root: meta.picture ? await bb.sdk.threads.storageLocation({ threadId: workerId }).then(v => v.storageRootPath, () => "") : "",
        record: (result: string) => reflexes.record(workerId, "picture", result).catch(() => { }),
      } : undefined;
      return runPreReviewGate({
        signal,
        fresh: slips.needsGate(slip.id),
        picture,
        cwd: meta.cwd || reservation?.cwd || path || "",
        storage: join(bb.storage.experimental_directory(), "slips", slip.id),
        hostId, mainHostId,
        base: meta.base || reservation?.base || "",
        files: meta.files,
        slip,
        summary: meta.summary,
      });
    },
    async submitManagedReview(slip, result) {
      const workerId = slip.workerThread;
      if (!workerId) throw new Error("No worker bound to slip.");
      const { alreadyPassed } = await reviews.submit(workerId, workerId, result.packet, undefined, true, slip);
      if (alreadyPassed) {
        await landing.enqueue(workerId).catch(error => bb.log.warn(String(error)));
        const current = slips.forWorker(workerId);
        if (current?.id === slip.id && current.state === "reviewing" && current.version === slip.version)
          slips.reviewResult(current, null);
      }
    },
  });

  async function startCodeSlip(job: OpenSlip & { kind: "code" }, meta: CodeLaunchMeta): Promise<TaskSlip> {
    return await codeLaunchContext.run(meta, () => loops.start(job)) as TaskSlip;
  }
  async function startPlainSlip(job: OpenSlip, startNow: boolean, meta: CodeLaunchMeta) {
    const slip = slips.open(job);
    if (!startNow || slip.state !== "open") return slip;
    return codeLaunchContext.run(meta, async () => {
      const worker = await reserveNamedBotForSlip(slip);
      const bound = slips.start(slip, worker);
      if (bound.state === "working") {
        try { await dispatchNamedBotForSlip(bound); }
        catch {
          const current = slips.get(bound.id);
          if (current.state === "working" && current.version === bound.version) {
            const blocked = slips.blockForWorker(worker, "Check worker dispatch.");
            await notifySlipBlocked(blocked);
          }
          return slips.get(bound.id);
        }
      }
      return bound;
    });
  }
  /** Where a worker's files are. The local gate only runs on the main host. */
  async function gatePlace(workerId: string) {
    const thread = await bb.sdk.threads.get({ threadId: workerId });
    if (!thread.environmentId) throw new Error("Worker thread has no execution environment.");
    const [environment, config] = await Promise.all([
      bb.sdk.environments.get({ environmentId: thread.environmentId }),
      bb.sdk.system.config().catch(() => ({ primaryHostId: null as string | null })),
    ]);
    return { path: (environment as { path?: string }).path, hostId: environment.hostId, mainHostId: config.primaryHostId ?? null };
  }
  async function completeCodeSlip(ref: { id: string; version: number }, meta: CompleteMeta) {
    const { state, workerThread } = slips.get(ref.id);
    let resubmit: (() => Promise<TaskSlip>) | undefined;
    if (state === "reviewing" && workerThread) {
      // Resubmitting shuts the receipt route until a gate passes, so it needs one that can run here. The gate uses this same lookup.
      const place = await gatePlace(workerThread);
      if (place.hostId !== place.mainHostId) throw new Error("The local gate can't run for this worker, so the review and slip are unchanged. If the review ended without a verdict, submit a current receipt and packet with bb team review submit.");
      resubmit = () => reviews.reopen(workerThread, () => slips.resubmit(slips.get(ref.id)));
      meta = { ...meta, place };
    }
    const outcome = await completeContext.run(meta, () => loops.completeCode(ref, resubmit));
    if (outcome.slip.state === "blocked") await notifySlipBlocked(outcome.slip);
    return outcome;
  }
  async function startWorkflowLoop(job: Parameters<typeof loops.start>[0], meta: { code?: CodeLaunchMeta; workflow?: WorkflowRunMeta }) {
    if (job.kind === "code") return codeLaunchContext.run(meta.code, () => loops.start(job));
    return workflowRunContext.run(meta.workflow, () => loops.start(job));
  }

  registerTeamCli(bb, {
    reflexes,
    sendBotMessage: handoffs.send,
    openWork, landing, installSlot,
    learning,
    verification,
    reviews,
    slips,
    listVisibleSlips,
    resumeSlip,
    startExistingSlip,
    finishSlip,
    cancelSlip,
    drain: teamDrain,
    withCaller: async (threadId, fn) => {
      if (!threadId) return callerContext.run(null, fn);
      const chainList = await threadChain(threadId);
      const latest = chainList.at(-1) ?? threadId;
      const chain = new Set(chainList);
      chain.add(threadId);
      return callerContext.run({ threadId, chain, latest }, fn);
    },
    resolveThreadChain: threadChain,
    resolveLatestThread: (threadId) => latestRoleSegment(bb.storage.kv, threadId).catch(() => threadId),
    startCodeSlip,
    startPlainSlip,
    completeCodeSlip,
    startWorkflowLoop,
    registerBatch: batches,
    batchInventory: batches.inventory,
    batchRemove: batches.remove,
    batchRestore: batches.restore,
    askChief: askChief.ask,
    enqueueDecision: input => manualDecisions.enqueueWithAutonomy(input, autonomy),
    roleSkills,
    roleAvatars,
    coordinator,
    spawnIntoRole,
    qa,
    chiefThreadId,
    team,
    getSettings: async () => {
      const { animations, simpleModeChief } = await settings.get();
      return { simpleMode: true, animations, simpleModeChief };
    },
    setSettings: async (patch) => {
      await settings.experimental_set(patch);
      if (patch.simpleModeChief !== undefined) {
        await refreshRoutingChief();
      }
      bb.rpc.experimental_invalidate(["simple-mode"]);
    },
    listParentIds: async () => (await bb.storage.kv.list(parentPrefix)).map((key) => key.slice(parentPrefix.length)),
    markParent: async (threadId) => {
      await bb.storage.kv.set(`${parentPrefix}${threadId}`, true);
      await applyDefaultAlerts(threadId);
      bb.rpc.experimental_invalidate(["parent-threads", "simple-mode"]);
    },
  });

  registerRunningProgress(bb, {
    review: reviews.get,
    isPublicChat,
    async snapshotTeam(parentOf) {
      const chief = await chiefThreadId();
      const { map, records, names, lineage } = await team.placements(chief, Array.from(parentOf, ([id, parentThreadId]) => ({ id, parentThreadId })));
      return { placements: map, roles: records, optedOut: lineage.optedOut, teamNames: names, edges: lineage.edges, chiefId: chief };
    },
    isPrivateRole: isTitanPrivate,
  });

  bb.rpc.register(reviewBoardContract, { async reviewStages({ threadIds }) { return reviews.stages(threadIds); } });
  bb.rpc.register(verificationBoardContract, {
    async codeJobs({ threadIds }) { return verification.codeJobIds(threadIds); },
  });
  bb.rpc.register(parentBoardContract, {
    async childRows({ keys }) {
      const rows = keys.map((key) => { const [threadId, failed, state] = key.split("~"); return { key, threadId, failed: failed === "1", running: state === "running" }; });
      const ids = [...new Set(rows.map((row) => row.threadId))];
      // Every status in this request shares one placement read; each check itself stays fresh.
      const { botOf, previewBlock } = boardPrivacy(team, isTitanPrivate, id => captureEnabled(bb, id));
      const [reviewRows, statuses] = await Promise.all([
        reviews.stages(ids).catch(() => []),
        Promise.all(ids.map(async (threadId) => [threadId, await verification.status(threadId, botOf).catch(() => "unverified" as const)] as const)),
      ]);
      const reviewStages = new Map(reviewRows.map((row) => [row.threadId, row.reviewStage]));
      const verificationOf = new Map(statuses);
      return Object.fromEntries(await Promise.all(rows.map(async ({ key, threadId, failed, running }) => {
        const block = await previewBlock(threadId);
        if (block) return [key, { threadId, ...block, summary: null, inbox: [], retry: null }] as const;
        if (key.endsWith("~0~preview")) {
          return [key, { threadId, summary: null, inbox: [], retry: null }] as const;
        }
        // A running key is cached for the whole run, so it never carries requests: one read just before
        // the sidebar flags a request would otherwise outlive its answer. A pending request has its own key.
        const [output, interactions, decision] = await Promise.all([
          bb.sdk.threads.output({ threadId }).then((result) => result.output).catch(() => null),
          running ? Promise.resolve([]) : bb.sdk.threads.interactions.list({ threadId }).catch(() => []),
          failed
            ? bb.sdk.plugins.callRpc({ pluginId: "provider-retry", method: "decision.get", input: { threadId }, outputSchema: z.unknown() }).catch(() => null)
            : Promise.resolve(null),
        ]);
        return [key, {
          threadId,
          summary: summarize(typeof output === "string" ? output : null),
          inbox: toInboxItems(interactions),
          retry: toRetryState(decision),
          verification: verificationOf.get(threadId) ?? "unverified",
          ...(reviewStages.has(threadId) ? { reviewStage: reviewStages.get(threadId) } : {}),
        }] as const;
      })));
    },
    async getAlertLevel({ threadId }) {
      const own = await ownAlertLevel(threadId);
      const level = alertLevels.find((candidate) => candidate === own);
      // No level of its own means the global default, which notifies on every finished turn.
      return { level: level ?? "all" };
    },
    async setAlertLevel({ threadId, level }) {
      await setAlertLevel(threadId, level);
      bb.rpc.experimental_invalidate([`alerts:${threadId}`]);
      return { level };
    },
  });
}
