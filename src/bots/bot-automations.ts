import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { CronExpressionParser } from "cron-parser";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { countPendingInteractions } from "../decisions/pending-interactions";
import { resolveProviderPermission, permissionMode } from "../routing/provider-permission";
import { movingRoles } from "./role-handoff";
import { RetainSuccessor } from "../team/child-ownership";
import { report, runSummary, automationRunStatus, automationTrigger, botAutomationsContract, type BotAutomation } from "./bot-automations-contract";

/**
 * Each bot's automations, read live from BB's own Automations plugin. An
 * automation belongs to the bot whose chat it wakes, or, when it wakes none,
 * to the bot whose chat created it. Only the home preference lives here.
 */

const PLUGIN = "automations";

const engineAutomation = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  trigger: automationTrigger,
  execution: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("agent"), prompt: z.string(), permissionMode: permissionMode.optional(), targetThreadId: z.string().optional() }),
    z.object({ mode: z.literal("script") }),
  ]),
  createdByThreadId: z.string().nullable(),
  nextRunAt: z.number().nullable(),
  lastRunAt: z.number().nullable(),
  runCount: z.number(),
  lastRunStatus: automationRunStatus.nullable(),
  lastRunThreadId: z.string().nullable(),
  lastError: z.string().nullable(),
});
type EngineAutomation = z.infer<typeof engineAutomation>;
const overview = z.object({ automations: z.array(z.object({ automation: z.unknown() })) });

const targetOf = ({ execution }: EngineAutomation) => execution.mode === "agent" ? execution.targetThreadId ?? null : null;

const finished = (item: EngineAutomation, now: number) =>
  item.trigger.triggerType === "once" && !item.enabled && item.lastRunStatus !== "running"
    && (item.runCount > 0 || item.trigger.runAt <= now);

function toBotAutomation(item: EngineAutomation, runsIn: BotAutomation["runsIn"], now: number): BotAutomation {
  return {
    id: item.id,
    name: item.name,
    on: item.enabled,
    finished: finished(item, now),
    trigger: item.trigger,
    prompt: item.execution.mode === "agent" ? item.execution.prompt : null,
    runsIn,
    lastThreadId: item.lastRunThreadId,
    nextRunAt: item.nextRunAt,
    lastRunAt: item.lastRunAt,
    lastStatus: item.lastRunStatus,
    lastError: item.lastError,
    upcoming: upcomingRuns(item.trigger, now),
  };
}

function upcomingRuns(trigger: EngineAutomation["trigger"], now: number): number[] {
  if (trigger.triggerType === "once") return [];
  try {
    return CronExpressionParser.parse(trigger.cron, { currentDate: new Date(now), tz: trigger.timezone }).take(3).map((run) => run.getTime());
  } catch {
    return [];
  }
}

/** What sits first in the list: on, then off, each by its next run and then its name. */
const order = (a: BotAutomation, b: BotAutomation) =>
  Number(b.on) - Number(a.on) || (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) || a.name.localeCompare(b.name);

export function registerBotAutomations(bb: BbPluginApi, deps: {
  /** The bot a chat belongs to, also after the chat is archived. */
  botOf(threadId: string): Promise<string | null>;
}) {
  const call = (method: string, input: Parameters<BbPluginApi["sdk"]["plugins"]["callRpc"]>[0]["input"]) =>
    bb.sdk.plugins.callRpc({ pluginId: PLUGIN, method, input, outputSchema: z.unknown() });

  const available = async () => (await bb.sdk.plugins.list()).plugins.some((plugin) => plugin.id === PLUGIN && plugin.enabled);

  async function all(): Promise<EngineAutomation[]> {
    const { automations } = overview.parse(await call("automations_overview", null));
    // BB also lists records it can't read any more. Those carry no owner, so BB's own page keeps them.
    return automations.flatMap(({ automation }) => {
      const parsed = engineAutomation.safeParse(automation);
      return parsed.success ? [parsed.data] : [];
    });
  }

  async function ownedBy(role: string, items?: EngineAutomation[]): Promise<EngineAutomation[]> {
    const entries = items ?? await all();
    const owners = new Map<string, Promise<string | null>>();
    const ownerOf = (threadId: string) => {
      let owner = owners.get(threadId);
      if (!owner) {
        owner = deps.botOf(threadId);
        owners.set(threadId, owner);
      }
      return owner;
    };
    const mine = await Promise.all(entries.map(async (item) => {
      const threadId = targetOf(item) ?? item.createdByThreadId;
      return threadId !== null && await ownerOf(threadId) === role;
    }));
    return entries.filter((_, index) => mine[index]);
  }

  /** Every change re-checks ownership, so one bot's page can't touch another bot's automation. */
  async function change(role: string, id: string, method: string) {
    const item = (await ownedBy(role)).find((entry) => entry.id === id);
    if (!item) throw new Error("This automation is no longer on this bot.");
    const runner = targetOf(item);
    if (runner && (locked.has(runner) || movingRoles(bb.storage.kv).has(runner))) throw new Error("Wait for this chat to finish switching.");
    if (runner) locked.add(runner);
    try {
      await call(method, { projectId: item.projectId, automationId: id });
    } finally {
      if (runner) locked.delete(runner);
      bb.rpc.experimental_invalidate(["bot-automations"]);
    }
    return { ok: true as const };
  }

  const address = (item: EngineAutomation) => ({ projectId: item.projectId, automationId: item.id });
  const locked = new Set<string>();
  const running = (item: EngineAutomation) => item.lastRunStatus === "running" ||
    (item.enabled && (item.nextRunAt === null || item.nextRunAt <= Date.now() + 15000));

  async function history(item: EngineAutomation) {
    const result = await call("automations_runs", { ...address(item), limit: 5 });
    return z.object({ runs: z.array(runSummary) }).parse(result).runs;
  }

  // Optional local reporting, keyed by schedule so renaming or changing chats keeps it.
  // An external review contributes a read-only summary, never controls or its prompt.
  async function reporting(item: EngineAutomation, role: string, entries: EngineAutomation[]) {
    if (!bb.server.experimental_dataDir || !/^[\w-]+$/.test(item.id)) return {};
    const path = join(bb.server.experimental_dataDir, "bot-reports", item.id + ".json");
    const file = await readFile(path, "utf8").catch(() => null);
    if (!file || file.length > 32768) return {};
    const parsed = z.object({ report: report.optional(), reviewId: z.string().optional() }).safeParse(JSON.parse(file));
    if (!parsed.success) return {};
    const other = entries.find(entry => entry.id === parsed.data.reviewId && entry.projectId === item.projectId);
    const runner = other && targetOf(other);
    const owner = runner && await deps.botOf(runner);
    return {
      ...(parsed.data.report && { report: parsed.data.report }),
      ...(other && owner && owner !== role ? { review: {
        owner, name: other.name, trigger: other.trigger, on: other.enabled, lastRunAt: other.lastRunAt,
        lastStatus: other.lastRunStatus, nextRunAt: other.nextRunAt,
      } } : {}),
    };
  }

  async function checkRunner(threadId: string, side: "source" | "replacement") {
    const thread = await bb.sdk.threads.get({ threadId });
    // Like switchRoleModel, allow recovery from an error only on the original chat.
    const ready = thread.status === "idle" || (side === "source" && thread.status === "error");
    if (thread.archivedAt !== null || thread.deletedAt !== null || !ready ||
        thread.queuedMessageCount || countPendingInteractions(await bb.sdk.threads.interactions.list({ threadId }))) {
      throw new Error(side === "source"
        ? "Wait for the current chat to finish and resolve queued messages or unanswered questions."
        : "Choose an open, idle chat with no queued messages or unanswered questions.");
    }
    return thread;
  }

  async function checkJob(item: EngineAutomation, from: string, role: string) {
    if (targetOf(item) !== from || await deps.botOf(from) !== role || item.execution.mode !== "agent") {
      throw new Error("The runner changed. Open Automations again.");
    }
    if (running(item) || (await history(item)).some(run => run.status === "running")) {
      throw new Error("Wait for the scheduled run to finish or pause it before switching.");
    }
    if (item.execution.prompt.includes(from) || /(?:thread-storage[/\\]|BB_THREAD_STORAGE)/i.test(item.execution.prompt)) {
      throw new Error("These instructions refer to a specific chat or its files. Move those references to a shared location in Automations first.");
    }
  }

  // BB sends to an existing chat using its live model but the job's approval mode.
  // Patch only the target. Read it back even after a timeout before deciding to undo.
  async function rebind(item: EngineAutomation, from: string, to: string, role: string, automatic: boolean) {
    const [source, next, execution] = await Promise.all([
      bb.sdk.threads.get({ threadId: from }), checkRunner(to, "replacement"), bb.sdk.threads.defaultExecutionOptions({ threadId: to }),
    ]);
    if (!execution?.model || next.projectId !== item.projectId || source.projectId !== next.projectId ||
        source.environmentId !== next.environmentId || await deps.botOf(to) !== role ||
        item.execution.mode !== "agent" || !item.execution.permissionMode ||
        await resolveProviderPermission(bb, next.providerId, item.execution.permissionMode,
          next.environmentId ? { environmentId: next.environmentId } : undefined) !== item.execution.permissionMode) {
      throw new Error("Choose a chat on this bot with the same project, workspace and compatible approvals.");
    }
    await checkJob(item, from, role);
    const read = async () => (await all()).find(entry => entry.id === item.id && entry.projectId === item.projectId);
    const current = await read();
    if (!current || JSON.stringify(current) !== JSON.stringify(item)) throw new Error("The schedule changed. Try again.");
    const point = async (threadId: string) => {
      await call("automations_update", { ...address(item), agent: { target: { type: "target-thread", threadId } } }).catch(() => undefined);
      bb.rpc.experimental_invalidate(["bot-automations"]);
      return read();
    };
    async function rollback() {
      const latest = await read();
      if (!latest) throw new Error("Couldn’t confirm the schedule.");
      if (targetOf(latest) !== to) return;
      if (running(latest) || await deps.botOf(from) !== role || await deps.botOf(to) !== role || targetOf((await point(from)) ?? latest) !== from) throw new Error("Check the runner in Automations.");
    }
    try {
      const changed = await point(to);
      if (!changed || targetOf(changed) !== to || changed.enabled !== item.enabled || changed.nextRunAt !== item.nextRunAt ||
          changed.lastRunAt !== item.lastRunAt || running(changed) || await deps.botOf(to) !== role) {
        throw new Error("Couldn’t confirm the new runner. Check Automations before trying again.");
      }
      await checkRunner(to, "replacement");
      if (automatic) await checkRunner(from, "source");
      if (automatic && (await all()).some(entry => targetOf(entry) === from && !finished(entry, Date.now()))) {
        throw new Error("Another schedule started using the original chat. Try again.");
      }
      return rollback;
    } catch (error) {
      try { await rollback(); } catch {
        if (automatic) throw new RetainSuccessor("Couldn’t confirm the runner. Both chats were kept. Check Automations.");
        throw new Error("Couldn’t confirm the runner. Check Automations.");
      }
      throw error;
    }
  }

  bb.rpc.register(botAutomationsContract, {
    async moveBotAutomation({ role, id, from, to }) {
      if (from === to || [from, to].some(t => locked.has(t) || movingRoles(bb.storage.kv).has(t))) throw new Error("Wait for the chat to finish switching.");
      locked.add(from);
      locked.add(to);
      try {
        const item = (await ownedBy(role)).find(entry => entry.id === id);
        if (!item || targetOf(item) !== from) throw new Error("The runner changed.");
        const source = await bb.sdk.threads.get({ threadId: from });
        if (!source.archivedAt && !source.deletedAt) await checkRunner(from, "source");
        await rebind(item, from, to, role, false);
        return { ok: true as const };
      } finally { locked.delete(from); locked.delete(to); }
    },
    async listBotAutomations({ role }) {
      if (!await available()) return { available: false, items: [] };
      const now = Date.now();
      const entries = await all();
      const items = await Promise.all((await ownedBy(role, entries)).map(async (item) => {
        const threadId = targetOf(item);
        if (!threadId) return toBotAutomation(item, null, now);
        const [thread, options, recent, extra] = await Promise.all([
          bb.sdk.threads.get({ threadId }).catch(() => null),
          bb.sdk.threads.defaultExecutionOptions({ threadId }).catch(() => null),
          item.lastRunAt !== null ? history(item).catch(() => undefined) : undefined,
          reporting(item, role, entries).catch(() => ({})),
        ]);
        return {
          ...toBotAutomation(item, {
            threadId, title: thread?.title || thread?.titleFallback || null,
            open: thread !== null && thread.archivedAt === null && thread.deletedAt === null,
          }, now),
          ...(thread?.providerId && { execution: { providerId: thread.providerId, model: options?.model ?? null,
            ...(options?.reasoningLevel && { reasoningLevel: options.reasoningLevel }) } }),
          ...(recent && { recent }), ...extra,
        };
      }));
      return { available: true, items: items.sort(order) };
    },
    setBotAutomationOn: ({ role, id, on }) => change(role, id, on ? "automations_resume" : "automations_pause"),
    runBotAutomation: ({ role, id }) => change(role, id, "automations_run"),
    deleteBotAutomation: ({ role, id }) => change(role, id, "automations_delete"),
  });

  return async function prepareSwitch(from: string, crossProvider: boolean) {
    if (locked.has(from)) throw new Error("Wait for the runner change to finish.");
    const plugin = (await bb.sdk.plugins.list()).plugins.find(p => p.id === PLUGIN);
    if (!plugin) return;
    if (!plugin.enabled) {
      // Disabled BB plugins reject even read-only RPCs. Archiving an unchecked
      // chat could strand a stored job when Automations is turned back on.
      if (crossProvider) throw new Error("Turn on Automations so BB can check this chat’s schedules before closing it.");
      return;
    }
    const targets = async () => (await all()).filter(entry => targetOf(entry) === from && !finished(entry, Date.now()));
    const jobs = await targets();
    if (locked.has(from)) throw new Error("Wait for the runner change to finish.");
    const job = jobs[0];
    if (crossProvider && jobs.length > 1) throw new Error("Several automations use this chat. Move the others to their own chats first.");
    const role = job && await deps.botOf(from);
    if (crossProvider && job && (!role || job.trigger.triggerType !== "schedule")) throw new Error("Move the reminder or unassigned automation to another chat first.");
    if (job && role && crossProvider) await checkJob(job, from, role);
    if (!crossProvider) {
      for (const entry of jobs) {
        if (running(entry) || (await history(entry)).some(r => r.status === "running")) throw new Error("Wait for the scheduled run to finish.");
      }
    }
    return async (to: string, providerId: string, model: string, reasoning?: string) => {
      if (JSON.stringify(await targets()) !== JSON.stringify(jobs)) throw new Error("This chat’s schedules changed. Try again.");
      if (!job || !role) return;
      // spawn returns before the agent-only context turn has settled. Never
      // accept an errored handoff or send a probe message to make it finish.
      if (crossProvider) {
        const deadline = Date.now() + 30000;
        while (Date.now() < deadline) {
          const replacement = await bb.sdk.threads.get({ threadId: to });
          if (!["active", "starting", "pending"].includes(replacement.status) || replacement.queuedMessageCount) break;
          await new Promise(resolve => setTimeout(resolve, 300));
        }
        await checkRunner(from, "source");
      }
      const next = await checkRunner(to, crossProvider ? "replacement" : "source");
      const options = await bb.sdk.threads.defaultExecutionOptions({ threadId: to });
      if (next.providerId !== providerId || options?.model !== model || (reasoning && options.reasoningLevel !== reasoning)) {
        throw new Error("Couldn’t confirm the new model. Check the chat before trying again.");
      }
      if (crossProvider) {
        if ((await targets()).length !== 1) throw new Error("The old chat’s schedules changed. Try again.");
        return rebind(job, from, to, role, true);
      }
    };
  };
}
