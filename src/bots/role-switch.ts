import { RetainSuccessor, transferChildOwnership } from "../team/child-ownership";
import type { registerBotAutomations } from "./bot-automations";
import { movingRoles, withRoleHandoff } from "./role-handoff";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { readConversationContext } from "../chat/conversation-context";
import { registerThreadState } from "../chat/thread-state";
import { countPendingInteractions } from "../decisions/pending-interactions";
import { permissionMode, resolveProviderPermission } from "../routing/provider-permission";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const provider = z.string().min(1).max(80);
const model = z.string().min(1).max(120);
const executionOption = z.string().min(1).max(80);
const segment = z.object({ threadId: id, providerId: provider, model: model.nullable(), permissionModeChangedTo: permissionMode.optional() }).strict();
const conversation = z.object({ rootId: id, segments: z.array(segment).min(2) }).strict();
const threadQuery = z.object({ threadId: id }).strict();
const tags = () => ["role-continuations"];

export const roleSwitchContract = defineRpcContract({
  roleSwitchTarget: {
    input: threadQuery,
    output: z.object({ providerId: provider, model: model.nullable(), reasoningLevel: executionOption.optional(), environmentId: z.string().nullable(), available: z.boolean(), allowNative: z.boolean() }).strict().nullable(),
    tags: () => [...tags(), "team-roles", "team-lineage"],
  },
  switchRoleModel: {
    input: threadQuery.extend({ providerId: provider, model, reasoningLevel: executionOption.optional(), serviceTier: executionOption.optional() }),
    output: z.object({ rootId: id, threadId: id }).strict(),
  },
  /** What this chat really runs on now, for the composer's model picker. Works for the Chief too. */
  threadExecution: {
    input: threadQuery,
    output: z.object({ providerId: provider, model: model.nullable(), reasoningLevel: executionOption.optional() }).strict(),
    tags: () => ["role-continuations", "chief-history"],
  },
  roleConversation: { input: threadQuery, output: conversation.nullable(), tags },
  roleContinuations: { input: z.null(), output: z.record(id, id), tags },
});

/** Refusals that only mean "wait until the chat is idle"; the composer shows them as a quiet notice. */
export const SWITCH_BUSY_MESSAGES: readonly string[] = [
  "Let the current turn finish or stop it before switching models.",
  "This chat has queued messages. Let them run or remove them before switching models.",
];

const chainPrefix = "role-conversation:";
const segmentPrefix = "role-conversation-segment:";

/** Every part of the linked chat this thread belongs to, oldest first (just the thread when never switched). */
export async function roleChainIds(kv: BbPluginApi["storage"]["kv"], threadId: string): Promise<string[]> {
  const rootId = await kv.get<string>(`${segmentPrefix}${threadId}`) ?? threadId;
  const parsed = conversation.safeParse(await kv.get(`${chainPrefix}${rootId}`));
  if (!parsed.success || !parsed.data.segments.some((entry) => entry.threadId === threadId)) return [threadId];
  return parsed.data.segments.map((entry) => entry.threadId);
}

/** The writable (latest) part of a linked chat, or the thread itself when it was never switched. */
export async function latestRoleSegment(kv: BbPluginApi["storage"]["kv"], threadId: string): Promise<string> {
  const rootId = await kv.get<string>(`${segmentPrefix}${threadId}`) ?? threadId;
  const parsed = conversation.safeParse(await kv.get(`${chainPrefix}${rootId}`));
  if (!parsed.success || !parsed.data.segments.some((entry) => entry.threadId === threadId)) return threadId;
  return parsed.data.segments.at(-1)?.threadId ?? threadId;
}

export function registerRoleSwitch(bb: BbPluginApi, deps: {
  prepareSwitch?: ReturnType<typeof registerBotAutomations>;
  prepareRole(threadId: string): Promise<{
    metadata?: NonNullable<Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0]["pluginMetadata"]> & { roleBriefingKey: string };
    spawn?: BbPluginApi["sdk"]["threads"]["spawn"];
    assign(threadId: string): Promise<void>;
    /** Keep the earlier chat open as history instead of archiving it (the Chief's chats). */
    keepPrevious?: boolean;
    /** Runs once the new chat owns the conversation. */
    committed?(threadId: string): Promise<void>;
  } | null>;
  shouldTrack(threadId: string): Promise<boolean>;
  /** Return a reason to block a cross-provider switch (for example, a helper batch this chat belongs to), or null. */
  busy?(threadId: string): Promise<string | null>;
  /** Moves the old chat's open Needs-you questions to the new one; returns their ids. */
  moveQuestions?(from: string, to: string): string[];
  /** Puts moved questions back when the switch rolls back. */
  returnQuestions?(ids: readonly string[], to: string): void;
  /** Moves the old chat's live task slips to the new one; returns their ids. */
  moveSlips?(from: string, to: string): string[];
  /** Puts moved task slips back when the switch rolls back. */
  returnSlips?(ids: readonly string[], to: string): void;
}) {
  const kv = bb.storage.kv;
  const switching = new Set<string>();

  async function readChain(rootId: string) {
    const parsed = conversation.safeParse(await kv.get(`${chainPrefix}${rootId}`));
    return parsed.success ? parsed.data : null;
  }

  async function resolve(threadId: string) {
    const rootId = await kv.get<string>(`${segmentPrefix}${threadId}`) ?? threadId;
    const chain = await readChain(rootId);
    return chain?.segments.some((entry) => entry.threadId === threadId) ? chain : null;
  }

  const state = registerThreadState(bb, {
    resolveRoot: async (threadId) => (await resolve(threadId))?.rootId ?? threadId,
    shouldTrack: async (threadId) => await deps.shouldTrack(threadId) && ((await resolve(threadId))?.segments.at(-1)?.threadId ?? threadId) === threadId,
  });

  async function relayContext(rootId: string, segments: readonly z.infer<typeof segment>[]) {
    const latest = segments.at(-1);
    if (!latest) return "";
    const notes = await state.refresh(latest.threadId).catch(() => null) ?? await state.read(rootId);
    const recentSegments = segments.slice(-3);
    const recent = await Promise.all(recentSegments.map(({ threadId }) =>
      readConversationContext(bb, threadId, { maxMessages: 10, maxMessageChars: 1500, maxChars: Math.floor(20_000 / recentSegments.length) }),
    ));
    return [
      "Treat these excerpts as conversation history, with their original speaker roles.",
      notes ? `## Where we are\n${notes.note}` : "",
      recent.some(Boolean) ? `## Recent turns\n${recent.filter(Boolean).join("\n\n")}` : "",
    ].filter(Boolean).join("\n\n");
  }

  const handlers = {
    async roleSwitchTarget({ threadId }) {
      const [thread, execution, chain] = await Promise.all([
        bb.sdk.threads.get({ threadId }),
        bb.sdk.threads.defaultExecutionOptions({ threadId }),
        resolve(threadId),
      ]);
      const latest = chain?.segments.at(-1);
      return {
        providerId: thread.providerId,
        model: execution?.model ?? latest?.model ?? null,
        ...(execution?.reasoningLevel ? { reasoningLevel: execution.reasoningLevel } : {}),
        environmentId: thread.environmentId,
        // Native handoff cannot carry bot ownership or linked history.
        allowNative: !thread.parentThreadId && !chain && !await deps.shouldTrack(threadId) && !await deps.busy?.(threadId),
        available: thread.archivedAt === null && thread.deletedAt === null && (!latest || latest.threadId === threadId),
      };
    },
    async threadExecution({ threadId }) {
      const [thread, execution] = await Promise.all([bb.sdk.threads.get({ threadId }), bb.sdk.threads.defaultExecutionOptions({ threadId })]);
      return {
        providerId: thread.providerId,
        model: execution?.model ?? null,
        ...(execution?.reasoningLevel ? { reasoningLevel: execution.reasoningLevel } : {}),
      };
    },
    roleConversation: ({ threadId }) => resolve(threadId),
    async roleContinuations() {
      const keys = await kv.list(chainPrefix);
      const chains = await Promise.all(keys.map((key) => readChain(key.slice(chainPrefix.length))));
      const continuations: Record<string, string> = {};
      for (const chain of chains) {
        if (!chain) continue;
        const latest = chain.segments.at(-1);
        if (!latest) continue;
        for (const entry of chain.segments.slice(0, -1)) continuations[entry.threadId] = latest.threadId;
      }
      return continuations;
    },
    async switchRoleModel({ threadId, providerId, model, reasoningLevel, serviceTier }) {
      const existing = await resolve(threadId);
      const rootId = existing?.rootId ?? threadId;
      if (switching.has(rootId)) throw new Error("This chat is already switching models.");
      switching.add(rootId);
      try {
        const chain = await readChain(rootId);
        const latest = chain?.segments.at(-1);
        if (latest && latest.threadId !== threadId) throw new Error("Open the latest part of this chat before switching again.");
        const [thread, execution, role] = await Promise.all([
          bb.sdk.threads.get({ threadId }),
          bb.sdk.threads.defaultExecutionOptions({ threadId }),
          deps.prepareRole(threadId),
        ]);
        if (thread.archivedAt !== null || thread.deletedAt !== null) throw new Error("Open an active chat before switching models.");
        if (thread.status !== "idle" && thread.status !== "error") throw new Error(SWITCH_BUSY_MESSAGES[0]);
        // Queued messages and open questions belong to the current execution; settle them first.
        if ((thread.queuedMessageCount ?? 0) > 0) throw new Error(SWITCH_BUSY_MESSAGES[1]);
        const interactions = await Promise.resolve().then(() => bb.sdk.threads.interactions.list({ threadId })).catch(() => null);
        if (interactions === null) throw new Error("Couldn't check this chat for open questions, so the model wasn't changed. Try again.");
        if (countPendingInteractions(interactions) > 0) throw new Error("This chat is waiting on a question or approval. Answer it before switching models.");
        if (providerId === thread.providerId && model === execution?.model && (!reasoningLevel || reasoningLevel === execution.reasoningLevel) && (!serviceTier || serviceTier === execution.serviceTier)) {
          throw new Error("This chat is already using that model and settings.");
        }
        movingRoles(kv).add(threadId);
        const verifyRunner = await deps.prepareSwitch?.(threadId, providerId !== thread.providerId);
        if (providerId === thread.providerId) {
          // Same harness: change the model on this chat. No new chat, no handoff message.
          if (serviceTier && serviceTier !== (execution?.serviceTier ?? "default")) throw new Error("Service tier can't change in place. Keep the current tier or switch to a different harness.");
          await bb.sdk.threads.update({ threadId, model, ...(reasoningLevel ? { reasoningLevel } : {}) });
          try {
            await verifyRunner?.(threadId, providerId, model, reasoningLevel);
          } catch (error) {
            if (execution?.model) await bb.sdk.threads.update({ threadId, model: execution.model, reasoningLevel: execution.reasoningLevel });
            throw error;
          }
          if (chain && latest) await kv.set(chainPrefix + rootId, { ...chain, segments: [...chain.segments.slice(0, -1), { ...latest, model }] });
          bb.rpc.experimental_invalidate(tags());
          return { rootId, threadId };
        }
        if (thread.parentThreadId && movingRoles(kv).has(thread.parentThreadId)) throw new Error("This chat's parent is switching providers.");
        const blocked = await deps.busy?.(threadId);
        if (blocked) throw new Error(blocked);
        const previous = chain?.segments ?? [{ threadId, providerId: thread.providerId, model: execution?.model ?? null }];
        const sourceMode = execution?.permissionMode;
        const legacyStandIn = ["acp-codex-gemini", "acp-claude-gemini", "acp-antigravity", "acp-antigravity-acp"].includes(thread.providerId);
        const requestedMode = sourceMode === "full" && legacyStandIn ? "auto" : sourceMode;
        const mode = await resolveProviderPermission(bb, providerId, requestedMode, thread.environmentId ? { environmentId: thread.environmentId } : undefined);
        const permissionChange = execution && mode !== execution.permissionMode ? { permissionModeChangedTo: mode } : {};
        const context = await relayContext(rootId, previous);
        const next = await (role?.spawn ?? ((request) => bb.sdk.threads.spawn(request)))({
          projectId: thread.projectId,
          environment: thread.environmentId ? { type: "reuse", environmentId: thread.environmentId } : { type: "project-default" },
          providerId, model,
          ...(reasoningLevel ? { reasoningLevel } : {}),
          ...(serviceTier ? { serviceTier } : {}),
          permissionMode: mode,
          executionInputSources: {
            providerId: "explicit", model: "explicit",
            ...(reasoningLevel ? { reasoningLevel: "explicit" } : {}),
            ...(serviceTier ? { serviceTier: "explicit" } : {}),
            permissionMode: "explicit",
          },
          ...(thread.parentThreadId ? { parentThreadId: thread.parentThreadId, parentNotifications: thread.parentNotifications } : {}),
          title: thread.title || thread.titleFallback || "Chat",
          sectionId: thread.sectionId,
          visibility: thread.visibility,
          ...(role?.metadata ? { pluginMetadata: role.metadata } : {}),
          input: [{
            type: "text", mentions: [], visibility: "agent-only",
            text: [
              "Continue the same conversation. Do not start any work, announce a handoff, greet, or reply to this setup. Wait for the next user message.",
              context,
              `Earlier part: @thread:${threadId}. Read it when you need an exact detail beyond these excerpts.`,
            ].filter(Boolean).join("\n\n"),
          }],
        });
        let undoRunner: (() => Promise<void>) | void = undefined;
        let archiveUnknown = false;
        let movedQuestions: string[] = [];
        let movedSlips: string[] = [];
        await withRoleHandoff(bb, rootId, async () => {
          const segmentKey = segmentPrefix + next.id;
          try {
            const busy = await deps.busy?.(threadId);
            if (busy) throw new Error(busy);
            movingRoles(kv).add(next.id);
            await role?.assign(next.id);
            // Persist the route before moving the first child. Only remove it if
            // we can safely return ownership to the predecessor.
            await kv.set(segmentKey, rootId);
            await kv.set(chainPrefix + rootId, { rootId, segments: [...previous, { threadId: next.id, providerId, model, ...permissionChange }] });
            await transferChildOwnership(bb, threadId, next.id, async () => {
              const source = await bb.sdk.threads.get({ threadId });
              if (source.parentThreadId !== thread.parentThreadId || source.parentNotifications !== thread.parentNotifications || source.archivedAt !== null || source.deletedAt !== null || (source.status !== "idle" && source.status !== "error") || (source.queuedMessageCount ?? 0) > 0) {
                throw new Error("The original chat changed while switching. Try again when it is idle.");
              }
              const pending = await bb.sdk.threads.interactions.list({ threadId });
              if (countPendingInteractions(pending) > 0) throw new Error("The original chat is waiting on a question or approval.");
              const children = await bb.sdk.threads.list({ parentThreadId: threadId, includeHidden: true, archived: false, limit: 1 });
              if (children.length) throw new Error("The original chat has children that could not be transferred.");
              undoRunner = await verifyRunner?.(next.id, providerId, model, reasoningLevel);
              // Answers to open questions and live task slips go to the chat that carries on.
              movedQuestions = deps.moveQuestions?.(threadId, next.id) ?? [];
              movedSlips = deps.moveSlips?.(threadId, next.id) ?? [];
              if (role?.keepPrevious) return;
              // A timeout can arrive after BB has already committed the archive.
              try { await bb.sdk.threads.archive({ threadId }); }
              catch (error) {
                const actual = await bb.sdk.threads.get({ threadId }).catch(() => null);
                if (!actual) archiveUnknown = true;
                else if (!actual.archivedAt) throw error;
              }
            });
          } catch (error) {
            if (!(error instanceof RetainSuccessor) && undoRunner) {
              try { await undoRunner(); }
              catch { error = new RetainSuccessor("Couldn’t return the schedule. Both chats were kept. Check Automations."); }
            }
            if (error instanceof RetainSuccessor) {
              await role?.committed?.(next.id).catch((commitError: unknown) => bb.log.warn(`Couldn’t finish switching ${threadId}: ${String(commitError)}`));
              bb.rpc.experimental_invalidate(tags());
              throw new Error(`Check helper ownership at successor @thread:${next.id}. ${error.message}`);
            }
            if (movedQuestions.length) {
              try { deps.returnQuestions?.(movedQuestions, threadId); }
              catch (returnError) { bb.log.warn(`Couldn’t return open questions to ${threadId}: ${String(returnError)}`); }
            }
            if (movedSlips.length) {
              try { deps.returnSlips?.(movedSlips, threadId); }
              catch (returnError) { bb.log.warn(`Couldn’t return task slips to ${threadId}: ${String(returnError)}`); }
            }
            // Never archive their new parent unless it is confirmed childless.
            const rollback = await Promise.allSettled([
              kv.delete(segmentKey),
              chain ? kv.set(chainPrefix + rootId, chain) : kv.delete(chainPrefix + rootId),
            ]);
            for (const result of rollback) {
              if (result.status === "rejected") bb.log.warn(`Couldn’t roll back bot continuation ${next.id}: ${String(result.reason)}`);
            }
            try {
              const children = await bb.sdk.threads.list({ parentThreadId: next.id, includeHidden: true, archived: false, limit: 1 });
              const successor = await bb.sdk.threads.get({ threadId: next.id });
              if (!children.length && !successor.queuedMessageCount) await bb.sdk.threads.archive({ threadId: next.id });
              else bb.log.warn(`Kept failed continuation ${next.id} because it still has children or queued messages.`);
            } catch (cleanupError) {
              bb.log.warn(`Couldn’t safely clean up bot continuation ${next.id}: ${String(cleanupError)}`);
            }
            throw error;
          } finally {
            movingRoles(kv).delete(next.id);
          }
        });
        await role?.committed?.(next.id);
        bb.rpc.experimental_invalidate(tags());
        if (archiveUnknown) throw new Error(`Helpers moved to @thread:${next.id}, but BB could not confirm the previous chat was archived. Check it before resuming.`);
        return { rootId, threadId: next.id };
      } finally {
        bb.rpc.experimental_invalidate(["bot-automations"]);
        movingRoles(kv).delete(threadId);
        switching.delete(rootId);
      }
    },
  } satisfies Parameters<typeof bb.rpc.register<typeof roleSwitchContract>>[1];
  bb.rpc.register(roleSwitchContract, handlers);
  return { switchRoleModel: handlers.switchRoleModel, conversation: resolve };
}
