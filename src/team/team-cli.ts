import type { LandingEngine } from "../workflows/landing";
import { formatOpenWork, type OpenWorkService } from "../activity/open-work";
import { openWorkGroups, type OpenWorkGroup } from "../activity/open-work-contract";
import type { ReviewKind, ReviewPipeline } from "../workflows/review-pipeline";
import { dirname } from "node:path";
import { jobTarget, type JobTarget } from "../workflows/verification-contract";
import type { VerificationRegistry } from "../workflows/verification";
import { guardDispatch, readBrief, validateReferencedBrief } from "../routing/dispatch-guard";
import { learningActions, learningCommands } from "../memory/learning-cli";
import type { LearningStore } from "../memory/learning-store";
import { PluginCliError, cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import { RESULT_CARD_DIRECTIVE_NAME, ROLE_EYES, ROLE_SHAPES, roleIdentity } from "./team";
import { TeamError, type TeamStore } from "./team-store";
import { RoleSkillError, type RoleSkills } from "../bots/role-skills";
import { RoleAvatarError, type RoleAvatars } from "../bots/role-avatars";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, resolve as resolvePath } from "node:path";
import { MODEL_TARGETS, type ModelTargetId } from "../routing/model-labels";
import { routingHealth } from "../routing/routing-health";
import { permissionMode, type PermissionMode } from "../routing/provider-permission";
import { isSystemNotice } from "../decisions/live-asks";
import { manualDecisionRequest } from "../decisions/manual-decisions-contract";
import type { createManualDecisions } from "../decisions/manual-decisions";
import { parseQaTtl, type createQaLeases } from "../workflows/qa-leases";
import { teamInstallSlot } from "../workflows/install-slot";
import type { createTaskSlips } from "../workflows/task-slips";
import type { OpenSlip, TaskSlip } from "../workflows/task-slips-contract";
import type { createTeamDrain } from "../workflows/team-drain";
import { recipeInputError, recipeSlots, type createWorkflowLoops } from "../workflows/workflow-loops";
import type { runPreReviewGate } from "../workflows/pre-review-gate";

/** The Chief as a normal bot: one model switch, one linked history, one setting. */
export interface CoordinatorControls {
  switchModel(input: { threadId?: string; providerId: string; model?: string; reasoningLevel?: string }): Promise<{ chiefThreadId: string; previousChiefThreadId: string; inPlace: boolean }>;
  history(): Promise<{ current: string | null; chain: { threadId: string; providerId: string; model: string | null }[] }>;
  /** Pins a chat as the Chief, or null to fall back to the first parent thread. */
  set(threadId: string | null): Promise<void>;
  migrate(mode: "dry-run" | "apply" | "undo"): Promise<Record<string, unknown> & { summary: string }>;
}

/**
 * `bb team …`: everything the Simple mode sidebar does, for agents. Every
 * command takes --json and prints a stable object; errors come back as the
 * standard `{ ok: false, error }` envelope with a hint.
 */

interface TeamCliDeps {
  reflexes?: ReturnType<typeof import("../reflexes").registerReflexes>;
  sendBotMessage?: BbPluginApi["sdk"]["threads"]["send"];
  landing?: LandingEngine;
  installSlot?: ReturnType<typeof teamInstallSlot>;
  openWork?: OpenWorkService;
  team: TeamStore;
  qa: ReturnType<typeof createQaLeases>;
  learning: LearningStore;
  registerBatch?: (parentId: string, ids: readonly string[], round?: string) => Promise<{ helpers: string[]; delivered: boolean; unconfirmed?: boolean }>;
  enqueueDecision?: (input: Parameters<ReturnType<typeof createManualDecisions>["enqueue"]>[0]) => ReturnType<ReturnType<typeof createManualDecisions>["enqueueWithAutonomy"]>;
  batchRemove?: (parentId: string, ids: readonly string[]) => Promise<{ id: string; removed: boolean; reason?: string; coveredBy?: string[] }[]>;
  batchRestore?: (parentId: string, ids: readonly string[]) => Promise<{ id: string; restored: boolean; reason?: string }[]>;
  batchInventory?: (parentId: string) => Promise<{ id: string; fullId?: string; helpers: string[]; delivery: "waiting" | "unconfirmed" | "delivered"; waitingOn: { helper: string; reason: string }[]; coveredBy: string[] }[]>;
  roleSkills: RoleSkills;
  roleAvatars?: RoleAvatars;
  verification: VerificationRegistry;
  reviews: ReviewPipeline;
  slips?: ReturnType<typeof createTaskSlips>;
  listVisibleSlips?: (openOnly: boolean, caller: { threadId?: string | null; projectId?: string | null }) => Promise<TaskSlip[]>;
  resumeSlip?: (slipId: string, opts: {
    deadline: number; worker?: string; role?: string; kind?: TaskSlip["kind"];
    meta?: {
      prompt?: string; title?: string; providerId?: string; model?: string; reasoningLevel?: string;
      permissionMode?: PermissionMode; parentNotifications?: "auto" | "stuck" | "off";
      parentThreadId?: string | null; projectId?: string; create?: boolean;
      verificationTarget?: JobTarget; base?: string; files?: string[]; cwd?: string;
    };
  }) => Promise<TaskSlip>;
  startExistingSlip?: (slipId: string, opts: {
    deadline?: number; worker?: string; role?: string; kind?: TaskSlip["kind"];
    meta?: {
      prompt?: string; title?: string; providerId?: string; model?: string; reasoningLevel?: string;
      permissionMode?: PermissionMode; parentNotifications?: "auto" | "stuck" | "off";
      parentThreadId?: string | null; projectId?: string; create?: boolean;
      verificationTarget?: JobTarget; base?: string; files?: string[]; cwd?: string;
    };
  }) => Promise<TaskSlip>;
  finishSlip?: (slipId: string, proof: string | readonly string[]) => Promise<TaskSlip>;
  cancelSlip?: (slipId: string) => Promise<{ slip: TaskSlip; workerStopped: boolean }>;
  drain?: ReturnType<typeof createTeamDrain>;
  withCaller?: <T>(threadId: string | null, fn: () => Promise<T> | T) => Promise<T> | T;
  resolveThreadChain?: (threadId: string) => Promise<string[]>;
  resolveLatestThread?: (threadId: string) => Promise<string>;
  startCodeSlip?: (job: OpenSlip & { kind: "code" }, meta: {
    prompt?: string; title?: string; providerId?: string; model?: string; reasoningLevel?: string;
    permissionMode?: PermissionMode; parentNotifications?: "auto" | "stuck" | "off";
    parentThreadId?: string | null; projectId?: string; create?: boolean;
    verificationTarget?: JobTarget; base?: string; files?: string[]; cwd?: string;
  }) => Promise<TaskSlip>;
  startPlainSlip?: (job: OpenSlip, startNow: boolean, meta: {
    prompt?: string; title?: string; providerId?: string; model?: string; reasoningLevel?: string;
    permissionMode?: PermissionMode; parentNotifications?: "auto" | "stuck" | "off";
    parentThreadId?: string | null; projectId?: string; create?: boolean;
  }) => Promise<TaskSlip>;
  completeCodeSlip?: (ref: { id: string; version: number }, meta: {
    base?: string; files?: string[]; cwd?: string; summary?: string; picture?: string; reason?: string;
  }) => Promise<{ slip: TaskSlip; gate?: Awaited<ReturnType<typeof runPreReviewGate>> }>;
  startWorkflowLoop?: (job: Parameters<ReturnType<typeof createWorkflowLoops>["start"]>[0], meta: {
    code?: {
      prompt?: string; title?: string; providerId?: string; model?: string; reasoningLevel?: string;
      permissionMode?: PermissionMode; parentNotifications?: "auto" | "stuck" | "off";
      parentThreadId?: string | null; projectId?: string; create?: boolean;
      verificationTarget?: JobTarget; base?: string; files?: string[]; cwd?: string;
    };
    workflow?: { projectId?: string; cwd?: string };
  }) => Promise<unknown>;
  coordinator: CoordinatorControls;
  chiefThreadId: () => Promise<string | null>;
  askChief?: (input: { threadId: string; text: string; requestId?: string }, senderThreadId: string) => Promise<{ state: "sent" | "queued" | "duplicate" | "unconfirmed"; chiefThreadId: string; requestId: string }>;
  spawnIntoRole: (input: {
    role: string; prompt: string; title?: string; providerId?: string; model?: string; reasoningLevel?: string;
    permissionMode?: PermissionMode; parentNotifications?: "auto" | "stuck" | "off";
    parentThreadId?: string | null; callerThreadId?: string; projectId?: string; create?: boolean; verificationTarget?: JobTarget; job?: ReviewKind;
  }) => Promise<{ threadId: string; role: { name: string }; parentThreadId: string | null; note?: string }>;
  getSettings: () => Promise<{ simpleMode: boolean; animations: boolean; simpleModeChief: string }>;
  setSettings: (patch: { animations?: boolean; simpleModeChief?: string }) => Promise<void>;
  listParentIds: () => Promise<string[]>;
  markParent: (threadId: string) => Promise<void>;
}

const THREAD_ID = /^[A-Za-z0-9_-]{1,128}$/;
const json = { type: "boolean", description: "Print machine-readable JSON" } as const;
const LOOP_RECIPES = Object.keys(recipeSlots) as (keyof typeof recipeSlots)[];
const recipeHelp = LOOP_RECIPES.map(name => name + " (" + recipeSlots[name].join(", ") + ")").join(", ");

function parseDeadline(raw: string | undefined, defaultMs = 2 * 60 * 60_000): number {
  const now = Date.now();
  if (!raw?.trim()) return now + defaultMs;
  const trimmed = raw.trim();
  const rel = /^([1-9]\d*)([smhd])$/i.exec(trimmed);
  if (rel) {
    const unit = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[rel[2]!.toLowerCase()]!;
    return now + Number(rel[1]) * unit;
  }
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) throw new PluginCliError(`Couldn't parse deadline "${raw}".`, { code: "invalid_deadline", hint: "Use a duration like 30m or 2h, or an ISO timestamp." });
  return Math.trunc(parsed);
}

function parseJsonStringArray(raw: string, label: string): string[] {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new PluginCliError(`${label} must be valid JSON.`, { code: "invalid_json" }); }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw new PluginCliError(`${label} must be a JSON array of non-empty strings.`, { code: "invalid_json" });
  }
  return value;
}

function parseSlotMap(items: readonly string[] | undefined, label: string): Record<string, string> {
  const map: Record<string, string> = Object.create(null);
  for (const item of items ?? []) {
    const idx = item.indexOf("=");
    if (idx <= 0 || idx === item.length - 1) throw new PluginCliError(`Invalid ${label} "${item}". Use slot=value.`, { code: "invalid_option" });
    const slot = item.slice(0, idx).trim();
    const value = item.slice(idx + 1).trim();
    if (!slot || !value || Object.hasOwn(map, slot)) throw new PluginCliError("Supply each slot once with a value.");
    map[slot] = value;
  }
  return map;
}

function parseExecutionMap(items: readonly string[] | undefined): Record<string, { providerId: string; model?: string; reasoningLevel?: string }> | undefined {
  if (!items?.length) return undefined;
  const map: Record<string, { providerId: string; model?: string; reasoningLevel?: string }> = Object.create(null);
  for (const [slot, spec] of Object.entries(parseSlotMap(items, "--execution"))) {
    const [providerId, model, reasoningLevel, extra] = spec.split(":");
    if (!providerId?.trim() || !model?.trim() || extra !== undefined || reasoningLevel?.trim() === "") {
      throw new PluginCliError(`Invalid --execution for ${slot}. Use slot=provider:model[:reasoning].`, { code: "invalid_option" });
    }
    map[slot] = { providerId: providerId.trim(), model: model.trim(), ...(reasoningLevel?.trim() ? { reasoningLevel: reasoningLevel.trim() } : {}) };
  }
  return map;
}

function out(value: unknown, asJson: boolean | undefined, text: string) {
  return { exitCode: 0, stdout: asJson ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n` };
}

async function guard<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof TeamError || error instanceof RoleSkillError || error instanceof RoleAvatarError) throw new PluginCliError(error.message, { code: error.code, hint: error.hint });
    throw error;
  }
}

export function registerTeamCli(bb: BbPluginApi, deps: TeamCliDeps) {
  const { team } = deps;
  const installSlot = deps.installSlot ?? teamInstallSlot(bb);
  bb.background.schedule("install-slot-recovery", "* * * * *", async () => {
    try { await installSlot.status(); }
    catch (error) { bb.log.warn(`Install slot recovery: ${String(error)}`); }
  });

  async function threadInfo(threadId: string) {
    if (!THREAD_ID.test(threadId)) throw new PluginCliError(`"${threadId}" isn't a thread id.`, { code: "invalid_thread", hint: "Thread ids look like thr_abc123. Run `bb thread list` to find one." });
    const thread = await bb.sdk.threads.get({ threadId }).catch(() => null) as { id: string; title?: string | null; status?: string; archivedAt?: number | null } | null;
    if (!thread) throw new PluginCliError(`No thread ${threadId}.`, { code: "thread_not_found", hint: "Run `bb thread list` to find the thread id." });
    return { id: thread.id, title: thread.title || "Untitled thread", status: thread.status ?? "idle", archived: typeof thread.archivedAt === "number" };
  }

  async function chief() {
    const chosen = (await deps.getSettings()).simpleModeChief.trim();
    const id = await deps.chiefThreadId();
    if (!id) return null;
    const info = await threadInfo(id).catch(() => null);
    return info && { ...info, pinned: THREAD_ID.test(chosen) };
  }

  async function roleStatus(name: string) {
    const rows = await team.history(name, { summaries: 1 });
    const open = rows.filter((row) => !row.archived);
    const current = open[0] ?? null;
    let status: "free" | "working" | "needs-you" | "stuck" | "idle" = current ? "idle" : "free";
    if (current) {
      const pending = await bb.sdk.threads.interactions.list({ threadId: current.threadId }).catch(() => []);
      if (Array.isArray(pending) && pending.some((item) => (item as { status?: string }).status === "pending")) status = "needs-you";
      else if (current.status === "active") status = "working";
      else if (current.status === "error") status = "stuck";
    }
    return { status, current, open, history: rows };
  }

  const cli = defineCli({
    name: "team",
    summary: "Manage your CrystalBot team: bots, their threads, the Chief, and settings",
    commands: {
      ...learningCommands(bb, deps.learning),
      ...Object.fromEntries((["acquire", "release", "status"] as const).map((action) => [`install-slot ${action}`, cliCommand({
        summary: `${action} the cooperative install slot`,
        options: { json },
        async run({ options }, ctx) {
          if (!ctx.threadId) throw new PluginCliError("Run this command from your helper thread.");
          try {
            const state = action === "status" ? await installSlot.status() : await installSlot[action](ctx.threadId);
            const held = state.owner === ctx.threadId;
            const position = state.queue.indexOf(ctx.threadId) + 1;
            const message = held ? "You hold the install slot." : position ? "Queued. End this turn and wait for a direct handoff." : "You do not hold the install slot.";
            return out({ ok: true, held, position }, options.json, message + " The slot does not authorize an install.");
          } catch (error) {
            throw new PluginCliError(error instanceof Error ? error.message : "Install slot unavailable.");
          }
        },
      })])),
      ...Object.fromEntries((["status", "audit", "run", "record"] as const).map(action => [`landing ${action}`, cliCommand({
        summary: ({ status: "Show landing receipts", audit: "Classify code jobs without changing records",
          run: "Run the next approved local landing", record: "Import a completed install journal and release its slot" })[action],
        options: { json, probe: { type: "boolean", description: "Check the running server build and slot" } },
        async run({ options }) {
          return guard(async () => {
            const engine = deps.landing;
            if (!engine) throw new PluginCliError("Landing unavailable.");
            if (action === "run" || action === "record") await engine.processQueue(action === "run");
            const result = action === "audit" ? await engine.audit() : options.probe ? await engine.probe() : await engine.records();
            return out(result, options.json, JSON.stringify(result, null, 2));
          });
        },
      })])),
      "open-work": cliCommand({
        summary: "Show derived read-only open work (stopped/failed chats, code awaiting next step, Needs you, scheduled)",
        options: {
          project: { type: "string", description: "Project id to scope to (must match Chief project)" },
          role: { type: "string", description: "Filter by bot/role name" },
          query: { type: "string", description: "Filter metadata by text (title, bot, status, thread id)" },
          group: { type: "enum", values: openWorkGroups, description: "Only show one group: stopped, code, needsYou, or scheduled" },
          limit: { type: "integer", min: 1, max: 100, description: "Max items per group (1-100, default 20)" },
          "row-offset": { type: "integer", min: 0, max: 100000, description: "Row offset within each group for paginating past 100 items" },
          cursor: { type: "integer", min: 0, max: 100000, description: "Offset into idle chats for checking older interruptions" },
          "thread-offset": { type: "integer", min: 0, max: 100000, description: "Outer thread-scan offset for projects with over 1000 unarchived threads" },
          "exclude-automation": { type: "string", description: "Automation id to exclude (used by the morning digest script)" },
          json,
        },
        async run({ options }, ctx) {
          return guard(async () => {
            if (!deps.openWork) throw new PluginCliError("Open work is unavailable.", { code: "open_work_unavailable" });
            const limit = options.limit === undefined ? undefined : Number(options.limit);
            if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
              throw new PluginCliError("Use a limit between 1 and 100.", { code: "invalid_limit" });
            }
            const rowOffset = options["row-offset"] === undefined ? undefined : Number(options["row-offset"]);
            if (rowOffset !== undefined && (!Number.isInteger(rowOffset) || rowOffset < 0)) {
              throw new PluginCliError("Use a non-negative integer row offset.", { code: "invalid_row_offset" });
            }
            const eventsCursor = options.cursor === undefined ? undefined : Number(options.cursor);
            if (eventsCursor !== undefined && (!Number.isInteger(eventsCursor) || eventsCursor < 0)) {
              throw new PluginCliError("Use a non-negative integer cursor.", { code: "invalid_cursor" });
            }
            const threadOffset = options["thread-offset"] === undefined ? undefined : Number(options["thread-offset"]);
            if (threadOffset !== undefined && (!Number.isInteger(threadOffset) || threadOffset < 0)) {
              throw new PluginCliError("Use a non-negative integer thread offset.", { code: "invalid_thread_offset" });
            }
            const snapshot = await deps.openWork.collect(
              {
                ...(options.project ? { projectId: options.project } : {}),
                ...(options.role ? { role: options.role } : {}),
                ...(options.query ? { query: options.query } : {}),
                ...(options.group ? { group: options.group as OpenWorkGroup } : {}),
                ...(limit !== undefined ? { limit } : {}),
                ...(rowOffset !== undefined ? { rowOffset } : {}),
                ...(eventsCursor !== undefined ? { eventsCursor } : {}),
                ...(threadOffset !== undefined ? { threadOffset } : {}),
                ...(options["exclude-automation"] ? { excludeAutomationId: options["exclude-automation"] } : {}),
              },
              { threadId: ctx.threadId ?? null },
            );
            return out(snapshot, options.json, formatOpenWork(snapshot));
          });
        },
      }),
      ask: cliCommand({
        summary: "Show a question in this chat while this turn is active",
        options: {
          key: { type: "string", required: true, description: "Stable key for this question in this thread" },
          question: { type: "string", required: true, stdin: true, description: "Question to show above the chat composer" },
          choice: { type: "string", repeatable: true, description: "Suggested answer. Offer two to four real options, recommended first" },
          json,
        },
        async run({ options }, ctx) {
          if (!ctx.threadId || !deps.enqueueDecision) throw new PluginCliError("Run this command from the thread that needs the decision.");
          const request = manualDecisionRequest.safeParse({
            threadId: ctx.threadId, key: options.key, question: options.question,
            ...(options.choice?.length ? { choices: options.choice } : {}),
          });
          if (!request.success) throw new PluginCliError("Provide a key, a question, and either no choices or two to eight choices.");
          if (isSystemNotice(request.data.key) || request.data.key.startsWith("expired:")) throw new PluginCliError("That key is reserved for system notices. Choose another key.");
          const result = await deps.enqueueDecision(request.data);
          if (result.status === "conflict") throw new PluginCliError("That key already has a different question in this chat.");
          return out({ ok: true, ...result }, options.json, result.status === "closed"
            ? "This key is closed. If the user asked for clarification, use the new follow-up key from their request."
            : "The question appears in this chat while this turn is active. BB sends the answer here.");
        },
      }),
      batch: cliCommand({
        summary: "Send one update when a group of helpers finishes or stops",
        positionals: [{ name: "helpers", description: "Direct child thread IDs", required: true, variadic: true }],
        options: { round: { type: "string", description: "Name for a new run of the same helpers. Use the same name when retrying" }, json },
        async run({ positionals, options }, ctx) {
          if (!ctx.threadId || !deps.registerBatch) throw new PluginCliError("Run this command from the parent thread.");
          const batch = await deps.registerBatch(ctx.threadId, positionals.helpers, options.round);
          return out({ ok: true, ...batch }, options.json, batch.delivered
            ? "The batch update was sent."
            : batch.unconfirmed
              ? "Delivery unconfirmed: BB may or may not have delivered this update, so it will not resend it. Check the notice in this chat. Check the helpers before starting a new --round."
              : "BB will send one update when these helpers stop. You can end this turn.");
        },
      }),
      batches: cliCommand({
        summary: "Show this chat's waiting batch updates and what each still waits on. Read-only unless --remove or --restore",
        options: {
          remove: { type: "string", repeatable: true, description: "Full id of a waiting row to set aside. Only rows with no delivery marker whose helpers are all in another waiting row that stays, or a delivered legacy row. Saved for --restore" },
          restore: { type: "string", repeatable: true, description: "Full id of a set-aside row to put back" },
          yes: { type: "boolean", description: "Confirm --remove" },
          json,
        },
        async run({ options }, ctx) {
          // A chat sees and changes only its own batches: the calling thread is the parent, with no way to name another.
          if (!ctx.threadId || !deps.batchInventory) throw new PluginCliError("Run this command from the parent thread.");
          const parentId = ctx.threadId;
          if (options.remove?.length && options.restore?.length) throw new PluginCliError("Use --remove or --restore, not both.");
          if (options.remove?.length) {
            if (!options.yes || !deps.batchRemove) throw new PluginCliError("Add --yes to set these rows aside. Run without --remove first to see them.");
            const results = await deps.batchRemove(parentId, options.remove);
            return out({ ok: true, results }, options.json, results.map((result) => result.removed
              ? `${result.id.slice(0, 12)}: set aside${result.coveredBy?.length ? `; covered by ${result.coveredBy.map((id) => id.slice(0, 12)).join(", ")}` : ""}. Undo with --restore ${result.id}`
              : `${result.id.slice(0, 12)}: kept (${result.reason})`).join("\n"));
          }
          if (options.restore?.length) {
            if (!deps.batchRestore) throw new PluginCliError("Restoring isn't available here.");
            const results = await deps.batchRestore(parentId, options.restore);
            return out({ ok: true, results }, options.json, results.map((result) => `${result.id.slice(0, 12)}: ${result.restored ? "restored" : `not restored (${result.reason})`}`).join("\n"));
          }
          const batches = await deps.batchInventory(parentId);
          const lines = batches.map((batch) => [
            `${batch.id}: ${batch.helpers.length} helpers`,
            batch.delivery === "unconfirmed" ? "delivery unconfirmed: it may already have been sent and won't be resent. Check this chat before acting"
              : batch.delivery === "delivered" ? "already delivered; the waiting row clears on the next check"
              : batch.waitingOn.length ? `waiting on ${batch.waitingOn.map((item) => `${item.helper} (${item.reason})`).join(", ")}` : "ready to send on the next check",
            ...(batch.delivery === "waiting" && batch.coveredBy.length ? [`all its helpers are also in ${batch.coveredBy.join(", ")}`] : []),
          ].join("; "));
          return out({ ok: true, dryRun: true, batches }, options.json, [
            batches.length ? `${batches.length} waiting batch update${batches.length === 1 ? "" : "s"}:` : "No waiting batch updates.",
            ...lines,
            "Nothing was changed.",
          ].join("\n"));
        },
      }),
      list: cliCommand({
        summary: "List the Chief and every role with its status, current thread, and thread count",
        options: { json },
        async run({ options }) {
          return guard(async () => {
            const [roles, boss, settings] = await Promise.all([team.listRoles().then(deps.qa.visibleRoles), chief(), deps.getSettings()]);
            const rows = await Promise.all(roles.map(async (role) => {
              const state = await roleStatus(role.name);
              return {
                name: role.name, displayName: role.displayName ?? role.name, description: role.description, eyes: role.eyes, eyeColor: role.eyeColor ?? null, color: role.color, status: state.status,
                current: state.current && { threadId: state.current.threadId, title: state.current.title, summary: state.current.summary },
                openThreads: state.open.length, totalThreads: state.history.length,
              };
            }));
            const text = [
              `Sidebar animations ${settings.animations ? "on" : "off"}`,
              `Chief: ${boss ? `${boss.title} (${boss.id})${boss.pinned ? "" : " — first parent thread"}` : "none (bb team chief set <thread>)"}`,
              "",
              ...rows.map((row) => `${(row.displayName === row.name ? row.name : `${row.displayName} (${row.name})`).padEnd(14)} ${row.status.padEnd(9)} eye colour ${row.eyeColor ?? "auto"}  ${row.openThreads}/${row.totalThreads} threads  ${row.current ? `${row.current.title} (${row.current.threadId})` : "—"}`),
            ].join("\n");
            return out({ simpleMode: settings.simpleMode, animations: settings.animations, chief: boss, roles: rows }, options.json, text);
          });
        },
      }),
      show: cliCommand({
        summary: "Show one role: description, look, status, and its whole thread history (archived too)",
        positionals: [{ name: "role", description: "Role name, e.g. Builder", required: true }],
        options: { json },
        async run({ positionals, options }) {
          return guard(async () => {
            const role = await team.requireRole(positionals.role);
            const state = await roleStatus(role.name);
            const text = [
              `${role.displayName && role.displayName !== role.name ? `${role.displayName} (${role.name})` : role.name} — ${role.description || "no description"}`,
              `Status: ${state.status} · eyes ${role.eyes ?? "default"} · colour ${role.color ?? "default"}`,
              ...state.history.map((row) => `  ${row.threadId}  ${row.archived ? "[archived] " : ""}${row.title}${row.summary ? ` — ${row.summary}` : ""}`),
            ].join("\n");
            return out({ role: { ...role, displayName: role.displayName ?? role.name }, status: state.status, threads: state.history }, options.json, text);
          });
        },
      }),
      "role create": cliCommand({
        summary: "Create a new role (agent) on the team",
        positionals: [{ name: "name", description: "Role name, 1–40 characters (not \"Chief\")", required: true }],
        options: {
          description: { type: "string", description: "What this role does, up to 200 characters" },
          ephemeral: { type: "string", description: "Hide this QA role after its lease expires, e.g. 30m" },
          "eye-color": { type: "string", description: "black, white, ice-blue, mint, amber, rose, violet, red, #rrggbb, or auto" },
          shape: { type: "enum", values: [...ROLE_SHAPES, "default"], description: "Bot body shape, or default" },
          eyes: { type: "enum", values: ROLE_EYES, description: "Resting eye style for its bot avatar" },
          color: { type: "string", description: "pearl, obsidian (Midnight), amber, cyan, indigo, teal, orchid (Fuchsia), copper, slate, legacy palette name, or #rrggbb", aliases: ["colour"] },
          json,
        },
        async run({ positionals, options }) {
          return guard(async () => {
            const ttl = options.ephemeral !== undefined ? parseQaTtl(options.ephemeral) : undefined;
            const role = await team.createRole({ ephemeral: ttl !== undefined, name: positionals.name, description: options.description, eyes: options.eyes, shape: options.shape === "default" ? null : options.shape, eyeColor: ["auto", "default"].includes(options["eye-color"]?.trim().toLowerCase() ?? "") ? null : options["eye-color"], color: options.color });
            if (ttl) await deps.qa.role(role.name, role.createdAt, ttl);
            return out({ ok: true, role }, options.json, `Created ${role.name}. Give it work with \`bb team spawn "${role.name}" --prompt …\` or \`bb team assign <thread> "${role.name}"\`.`);
          });
        },
      }),
      "qa sweep": cliCommand({
        summary: "Check QA leases and orphaned test programs now",
        options: { json },
        async run({ options }) {
          await deps.qa.sweep();
          return out({ ok: true }, options.json, "Checked QA leases.");
        },
      }),
      "role restore": cliCommand({
        summary: "Restore a hidden QA role and cancel its lease",
        positionals: [{ name: "name", description: "Role name", required: true }],
        options: { json },
        async run({ positionals, options }) {
          return guard(async () => {
            const role = await deps.qa.restore(positionals.name);
            return out({ ok: true, role }, options.json, `Restored ${role.name}.`);
          });
        },
      }),
      "role update": cliCommand({
        summary: "Change a role's description, look, learning or memory privacy setting",
        positionals: [{ name: "name", description: "Role name", required: true }],
        options: {
          description: { type: "string", description: "New description, up to 200 characters" },
          "eye-color": { type: "string", description: "black, white, ice-blue, mint, amber, rose, violet, red, #rrggbb, or auto" },
          shape: { type: "enum", values: [...ROLE_SHAPES, "default"], description: "Bot body shape, or default" },
          eyes: { type: "enum", values: [...ROLE_EYES, "default"], description: "Resting eye style, or default" },
          color: { type: "string", description: "Palette name, #rrggbb, or default", aliases: ["colour"] },
          avatar: { type: "string", description: "Path to an image (.webp/.gif/.png), saved library id (e.g. rin/2d-chibi), or default" },
          learning: { type: "enum", values: ["on", "off"], description: "Show the learning card and enable lesson logging" },
          "memory-private": { aliases: ["titan-private"], type: "enum", values: ["on", "off"], description: "Require memory to be off for this role’s chats" },
          json,
        },
        constraints: [{ kind: "at-least-one", options: ["description", "eyes", "shape", "eye-color", "color", "avatar", "learning", "memory-private"] }],
        async run({ positionals, options }) {
          return guard(async () => {
            const hasMeta = options.description !== undefined || options.eyes !== undefined || options.shape !== undefined || options["eye-color"] !== undefined || options.color !== undefined || options.learning !== undefined || options["memory-private"] !== undefined;
            const role = hasMeta
              ? await team.updateRole(positionals.name, {
                  description: options.description,
                  eyes: options.eyes === "default" ? null : options.eyes,
                  shape: options.shape === "default" ? null : options.shape,
                  eyeColor: ["auto", "default"].includes(options["eye-color"]?.trim().toLowerCase() ?? "") ? null : options["eye-color"],
                  color: options.color === "default" ? null : options.color,
                  learning: options.learning === undefined ? undefined : options.learning === "on",
                  titanPrivate: options["memory-private"] === undefined ? undefined : options["memory-private"] === "on",
                })
              : await team.requireRole(positionals.name);
            let avatar: unknown = undefined;
            if (options.avatar !== undefined && deps.roleAvatars) {
              const saved = await deps.roleAvatars.set(role.name, options.avatar);
              avatar = saved ? { id: saved.id, label: saved.label, sourcePath: saved.sourcePath } : null;
            }
            return out(
              { ok: true, role, ...(avatar !== undefined ? { avatar } : {}) },
              options.json,
              avatar === null
                ? `Updated ${role.name} (reset avatar to default bot).`
                : avatar !== undefined
                  ? `Updated ${role.name} avatar to ${(avatar as { label: string }).label}.`
                  : `Updated ${role.name}.`,
            );
          });
        },
      }),
      "role rename": cliCommand({
        summary: "Rename a role; its threads and history move with it",
        positionals: [
          { name: "name", description: "Current role name", required: true },
          { name: "new-name", description: "New role name", required: true },
        ],
        options: { json },
        async run({ positionals, options }) {
          return guard(async () => {
            const { role, moved } = await team.renameRole(positionals.name, positionals["new-name"]);
            return out({ ok: true, role, movedThreads: moved }, options.json, `Renamed to ${role.name} (${moved} thread${moved === 1 ? "" : "s"} moved).`);
          });
        },
      }),
      "role skills": cliCommand({
        summary: "List a role's personal skills (threads in the role get them in their prompt)",
        positionals: [{ name: "role", description: "Role name", required: true }],
        options: { json },
        async run({ positionals, options }) {
          return guard(async () => {
            const role = await team.requireRole(positionals.role);
            const skills = await deps.roleSkills.list(role.name);
            return out({ role: role.name, skills }, options.json, skills.length
              ? [`${role.name}'s skills:`, ...skills.map((skill) => `  ${skill.name} — ${skill.description || "no description"}\n    ${skill.path}`)].join("\n")
              : `${role.name} has no skills yet. Add one with \`bb team role skill add "${role.name}" <name-or-path>\`.`);
          });
        },
      }),
      "role skill add": cliCommand({
        summary: "Give a role a skill: an installed skill's name, or the absolute path to a SKILL.md or skill folder",
        positionals: [
          { name: "role", description: "Role name", required: true },
          { name: "skill", description: "Skill name (in ~/.bb/skills) or absolute path to its SKILL.md or folder", required: true },
        ],
        options: { json },
        async run({ positionals, options }) {
          return guard(async () => {
            const role = await team.requireRole(positionals.role);
            const skill = await deps.roleSkills.add(role.name, positionals.skill, roleIdentity(role));
            return out({ ok: true, role: role.name, skill }, options.json,
              `${role.name} now has ${skill.name}. Threads started into ${role.name}, or assigned to it from now on, get it right away.`);
          });
        },
      }),
      "role skill remove": cliCommand({
        summary: "Take a skill away from a role (the skill's files are untouched)",
        positionals: [
          { name: "role", description: "Role name", required: true },
          { name: "skill", description: "Skill name as listed by `bb team role skills`", required: true },
        ],
        options: { json },
        async run({ positionals, options }) {
          return guard(async () => {
            const role = await team.requireRole(positionals.role);
            const removed = await deps.roleSkills.remove(role.name, positionals.skill, roleIdentity(role));
            if (!removed) throw new PluginCliError(`${role.name} has no skill called "${positionals.skill}".`, { code: "skill_not_on_role", hint: `Run \`bb team role skills "${role.name}"\`.` });
            return out({ ok: true, role: role.name, removed: positionals.skill }, options.json, `Removed ${positionals.skill} from ${role.name}.`);
          });
        },
      }),
      "role delete": cliCommand({
        summary: "Delete a role. Ask the user first. Needs --yes; add --unassign if it still has threads",
        positionals: [{ name: "name", description: "Role name", required: true }],
        options: {
          yes: { type: "boolean", description: "Confirm the user approved deleting this role" },
          unassign: { type: "boolean", description: "Also unassign its threads (threads are kept, only the role link goes)" },
          "delete-learning": { type: "boolean", description: "Confirm deletion of the bot’s saved learning record" },
          json,
        },
        async run({ positionals, options }) {
          return guard(async () => {
            if (!options.yes) {
              throw new PluginCliError(`Deleting ${positionals.name} needs --yes.`, { code: "confirmation_required", hint: "Ask the user first, then rerun with --yes." });
            }
            const result = await team.deleteRole(positionals.name, { unassign: options.unassign ?? false, deleteLearning: options["delete-learning"] ?? false });
            return out({ ok: true, ...result }, options.json, `Deleted ${result.name}${result.unassigned ? ` and unassigned ${result.unassigned} thread${result.unassigned === 1 ? "" : "s"}` : ""}.`);
          });
        },
      }),
      assign: cliCommand({
        summary: "Give a thread to a role (moves it if it had another role)",
        positionals: [
          { name: "thread", description: "Thread id, e.g. thr_abc123", required: true },
          { name: "role", description: "Role name", required: true },
        ],
        options: {
          create: { type: "boolean", description: "Create the role if it doesn't exist yet" },
          quiet: { type: "boolean", description: "Don't message the thread about the role's skills" },
          json,
        },
        async run({ positionals, options }) {
          return guard(async () => {
            const thread = await threadInfo(positionals.thread);
            const role = await team.assign(thread.id, positionals.role, { create: options.create ?? false });
            const told = options.quiet ? false : await deps.roleSkills.notifyThread(thread.id, role.name);
            return out({ ok: true, threadId: thread.id, role: role.name, skillsSent: told }, options.json,
              `${thread.title} now belongs to ${role.name}.${told ? ` It was told about ${role.name}'s skills.` : ""}`);
          });
        },
      }),
      unassign: cliCommand({
        summary: "Take a thread away from its role (the thread itself is untouched)",
        positionals: [{ name: "thread", description: "Thread id", required: true }],
        options: { json },
        async run({ positionals, options }) {
          return guard(async () => {
            const previous = await team.unassign(positionals.thread);
            return out({ ok: true, threadId: positionals.thread, previousRole: previous }, options.json,
              previous ? `Removed ${positionals.thread} from ${previous}. It follows its parent's role again, if any.` : `${positionals.thread} had no role of its own; it follows its parent.`);
          });
        },
      }),
      optout: cliCommand({
        summary: "Mark a thread Not on team: no role, and it stops inheriting its parent's role (its own sub-threads too)",
        positionals: [{ name: "thread", description: "Thread id", required: true }],
        options: { json },
        async run({ positionals, options }) {
          return guard(async () => {
            await team.optOut(positionals.thread);
            return out({ ok: true, threadId: positionals.thread, notOnTeam: true }, options.json,
              `${positionals.thread} is not on the team. Undo with \`bb team unassign ${positionals.thread}\`.`);
          });
        },
      }),
      where: cliCommand({
        summary: "Show where a thread sits in CrystalBot: a bot (own or inherited role), the Chief's helpers, or Other",
        positionals: [{ name: "thread", description: "Thread id", required: true }],
        options: { json },
        async run({ positionals, options }) {
          return guard(async () => {
            const placement = await team.placementFor(positionals.thread) ?? { kind: "other" as const };
            const text = placement.kind === "agent" ? `${placement.agent} (${placement.source === "manual" ? "its own role" : "inherited from a parent"})`
              : placement.kind === "chief" ? "the Chief" : placement.kind === "chief-helper" ? "the Chief's helpers" : "Other threads";
            return out({ ok: true, threadId: positionals.thread, placement }, options.json, `${positionals.thread}: ${text}`);
          });
        },
      }),
      // Kept for one release: running Chiefs may still have the old command in memory.
      ...Object.fromEntries(["route", "route-status", "route-reply"].map((name) => [name, cliCommand({
        summary: "Removed. Use bb team spawn for new work or bb team tell for the same job",
        positionals: [{ name: "args", description: "Ignored", required: false, variadic: true }],
        options: Object.fromEntries(["intent", "task", "request", "prompt", "thread", "project", "provider", "model", "handoff"].map((option) => [option, { type: "string" as const, description: "Ignored" }])),
        async run() {
          throw new PluginCliError("Use `bb team spawn` for new work or `bb team tell` for the same job.", { code: "route_removed" });
        },
      })])),
      tell: cliCommand({
        summary: "Send a task to an existing helper with a context-size guard",
        positionals: [{ name: "thread", description: "Helper thread id", required: true }],
        options: {
          prompt: { type: "string", required: true, stdin: true, description: "The task or follow-up" },
          "same-task": { type: "boolean", description: "Continue the existing task despite a long history" },
          "compact-first": { type: "boolean", description: "Ask BB to compact before sending" },
          json,
        },
        constraints: [{ kind: "at-most-one", options: ["same-task", "compact-first"] }],
        async run({ positionals, options }, ctx) {
          return guard(async () => {
            await threadInfo(positionals.thread);
            const placement = await team.placementFor(positionals.thread);
            if (placement?.kind !== "agent" && placement?.kind !== "chief-helper") throw new PluginCliError("That thread is not a team helper.", { code: "not_helper" });
            if (!options.prompt.trim()) throw new PluginCliError("The task is empty.", { code: "empty_prompt" });
            await guardDispatch(bb, positionals.thread, Boolean(options["same-task"] || options["compact-first"]));
            const sent = await (deps.sendBotMessage ?? bb.sdk.threads.send)({ threadId: positionals.thread, mode: options["compact-first"] ? "queue-if-active" : "steer-if-supported", ...(ctx.threadId ? { senderThreadId: ctx.threadId } : {}), input: [{ type: "text", text: options.prompt, mentions: [] }], ...(options["compact-first"] ? { compactFirst: true as const } : {}) });
            return out({ ok: true, threadId: positionals.thread, delivery: sent.delivery }, options.json, `${sent.delivery === "queued" ? "Queued for" : "Sent to"} ${positionals.thread}.`);
          });
        },
      }),
      spawn: cliCommand({
        summary: "Start a new thread straight into a role, as a helper of the Chief by default",
        positionals: [{ name: "role", description: "Role name", required: true }],
        options: {
          prompt: { type: "string", stdin: true, description: "The task. Use --prompt-stdin to pipe a brief" },
          "brief-file": { type: "string", description: "Read the task from a file on this thread’s machine" },
          title: { type: "string", description: "Thread title" },
          provider: { type: "string", description: "Provider id, e.g. claude-code or codex" },
          model: { type: "string", description: "Model id, e.g. claude-opus-5-5" },
          "reasoning-level": { type: "string", description: "low, medium, high, xhigh, max" },
          "permission-mode": { type: "enum", values: permissionMode.options, description: "Permission mode for this helper" },
          "parent-notifications": { type: "enum", values: ["auto", "stuck", "off"], description: "Which outcomes wake the parent. Use stuck for helpers in a batch" },
          parent: { type: "string", description: "Parent thread id (default: the Chief)" },
          "no-parent": { type: "boolean", description: "Start it without a parent thread" },
          create: { type: "boolean", description: "Create the role if it doesn't exist yet" },
          job: { type: "enum", values: ["code", "paper", "outreach"], description: "Register an independently reviewed job" },
          "verify-provider": { type: "string", description: "Expected provider to verify" },
          "verify-bot": { type: "string", description: "Expected bot to verify" },
          "verify-plugin": { type: "string", description: "Expected installed plugin ID" },
          "verify-thread": { type: "string", description: "Target bot thread used for the live check" },
          "verify-host": { type: "string", description: "Host ID holding the installed build" },
          "verify-install": { type: "string", description: "Absolute path to an installed build identity file" },
          "verify-digest": { type: "string", description: "SHA-256 of the installed build identity file" },
          "verify-revision": { type: "string", description: "Expected work revision" },
          "checks-json": { type: "string", description: "JSON array of finish checks; opens a tracked task slip" },
          request: { type: "string", description: "Stable request key for the task slip" },
          outcome: { type: "string", description: "Expected outcome for the task slip" },
          "user-words": { type: "string", description: "User's exact words for the task slip" },
          deadline: { type: "string", description: "Slip deadline (e.g. 2h or ISO timestamp). Information only: work carries on after it" },
          "max-rounds": { type: "integer", min: 1, max: Number.MAX_SAFE_INTEGER, description: "Review rounds (code capped at 3, others 1-5, default 3)" },
          "max-turns": { type: "integer", min: 1, max: 200, description: "Max worker turns (1-200, default 20)" },
          base: { type: "string", description: "Explicit git base for code pre-review gate" },
          ephemeral: { type: "string", description: "Archive this QA thread on completion or after its lease expires, e.g. 30m" },
          json,
        },
        constraints: [{ kind: "at-most-one", options: ["parent", "no-parent"] }, { kind: "exactly-one", options: ["prompt", "brief-file"] }],
        async run({ positionals, options }, ctx) {
          return guard(async () => {
            const prompt = options["brief-file"] !== undefined ? await readBrief(bb, options["brief-file"], ctx) : options.prompt;
            if (!prompt?.trim()) throw new PluginCliError("The task is empty.", { code: "empty_prompt" });
            if (options["brief-file"] === undefined) await validateReferencedBrief(bb, prompt, ctx);
            const ttl = options.ephemeral !== undefined ? parseQaTtl(options.ephemeral) : undefined;
            const targetOptions = [options["verify-provider"], options["verify-bot"], options["verify-thread"], options["verify-host"], options["verify-plugin"], options["verify-install"], options["verify-digest"], options["verify-revision"]];
            if (options.job !== "code" && targetOptions.some(Boolean)) throw new PluginCliError("Verification target fields require --job code.");
            const parsedTarget = options.job === "code" ? jobTarget.safeParse({ provider: targetOptions[0], bot: targetOptions[1], targetThreadId: targetOptions[2], hostId: targetOptions[3], pluginId: targetOptions[4], installPath: targetOptions[5], installedDigest: targetOptions[6], revision: targetOptions[7] }) : null;
            if (parsedTarget && !parsedTarget.success) throw new PluginCliError("Code jobs require --verify-provider, --verify-bot, --verify-host, --verify-plugin and --verify-install. Supply both --verify-digest and --verify-revision if already known.");
            const startedAt = Date.now();
            if (options["checks-json"] !== undefined) {
              if (!ctx.threadId) throw new PluginCliError("Run `bb team spawn --checks-json` from the owning thread.", { code: "missing_caller" });
              const checks = parseJsonStringArray(options["checks-json"], "--checks-json");
              const deadline = parseDeadline(options.deadline);
              const requestKey =
                options.request?.trim() || `spawn:${ctx.threadId}:${startedAt}`;
              const kind = options.job ?? "plain";
              const slipInput: OpenSlip = {
                requestKey,
                role: positionals.role,
                kind,
                userWords: options["user-words"]?.trim() || prompt.slice(0, 12000),
                outcome: options.outcome?.trim() || options.title?.trim() || prompt.slice(0, 2000),
                checks,
                deadline,
                ...(options["max-rounds"] !== undefined ? { maxRounds: Number(options["max-rounds"]) } : {}),
                ...(options["max-turns"] !== undefined ? { maxTurns: Number(options["max-turns"]) } : {}),
              };
              const launchMeta = {
                prompt,
                title: options.title,
                providerId: options.provider,
                model: options.model,
                reasoningLevel: options["reasoning-level"],
                permissionMode: options["permission-mode"],
                parentNotifications: options["parent-notifications"],
                parentThreadId: options["no-parent"] ? null : options.parent,
                projectId: ctx.projectId,
                create: options.create ?? false,
                verificationTarget: parsedTarget?.success ? parsedTarget.data : undefined,
                base: options.base,
                cwd: ctx.cwd,
              };
              const slip = kind === "code"
                ? await deps.startCodeSlip?.({ ...slipInput, kind: "code" }, launchMeta)
                : await deps.startPlainSlip?.(slipInput, true, launchMeta);
              if (!slip) throw new PluginCliError("Task slips are unavailable.", { code: "slips_unavailable" });
              if (ttl && slip.workerThread) await deps.qa.thread(slip.workerThread, ttl, startedAt);
              const card = slip.workerThread ? `::${RESULT_CARD_DIRECTIVE_NAME}{thread="${slip.workerThread}"}` : null;
              return out({ ok: true, slip, threadId: slip.workerThread, role: slip.role, ...(card ? { card } : {}) }, options.json,
                `Opened task slip ${slip.id} (${slip.state})${slip.workerThread ? ` on ${slip.workerThread} (${slip.role})` : ""}.${card ? `\nCard line for the Chief's reply: ${card}` : ""}`);
            }
            const { threadId, role: assigned, parentThreadId, note } = await deps.spawnIntoRole({
              role: positionals.role,
              prompt,
              title: options.title,
              providerId: options.provider,
              model: options.model,
              reasoningLevel: options["reasoning-level"],
              permissionMode: options["permission-mode"],
              parentNotifications: options["parent-notifications"],
              parentThreadId: options["no-parent"] ? null : options.parent,
              callerThreadId: ctx.threadId,
              projectId: ctx.projectId,
              create: options.create ?? false,
              verificationTarget: parsedTarget?.success ? parsedTarget.data : undefined,
              job: options.job,
            });
            if (ttl) await deps.qa.thread(threadId, ttl, startedAt);
            const thread = { id: threadId };
            const card = `::${RESULT_CARD_DIRECTIVE_NAME}{thread="${thread.id}"}`;
            return out({ ok: true, threadId: thread.id, role: assigned.name, parentThreadId: parentThreadId ?? null, card, ...(note ? { note } : {}) }, options.json,
              `Started ${thread.id} as ${assigned.name}${parentThreadId ? ` under ${parentThreadId}` : ""}.${note ? `\n${note}` : ""}\nCard line for the Chief's reply: ${card}`);
          });
        },
      }),
      "review submit": cliCommand({
        summary: "Submit a bounded review packet for automatic independent review",
        positionals: [{ name: "thread", description: "Writer thread", required: true }, { name: "file", description: "Absolute packet JSON path", required: true }],
        options: { machine: { type: "string", required: true, description: "Host containing the packet and artifacts" }, json },
        async run({ positionals, options }, ctx) {
          if (!ctx.threadId || !isAbsolute(positionals.file)) throw new PluginCliError("Run from the writer thread with an absolute packet path.");
          const originalSlip = deps.slips?.forWorker(ctx.threadId);
          const file = await bb.sdk.files.read({ hostId: options.machine, path: positionals.file, rootPath: dirname(positionals.file) });
          if (file.sizeBytes > 65536 || file.contentEncoding !== "utf8") throw new PluginCliError("Packet must be UTF-8 JSON under 64 KB.");
          let packet: unknown; try { packet = JSON.parse(file.content); } catch { throw new PluginCliError("Packet is not valid JSON."); }
          if (!packet || typeof packet !== "object" || !("hostId" in packet) || packet.hostId !== options.machine) throw new PluginCliError("Packet hostId must match --machine.");
          const result = await deps.reviews.submit(positionals.thread, ctx.threadId, packet, (alreadyPassed) => {
            if (!originalSlip || originalSlip.workerThread !== ctx.threadId || originalSlip.state !== "working") return;
            const current = deps.slips?.forWorker(ctx.threadId!);
            if (!current || current.id !== originalSlip.id || current.version !== originalSlip.version || current.state !== "working") return;
            const reviewing = deps.slips!.directReview(current);
            if (alreadyPassed && reviewing.state === "reviewing") deps.slips!.reviewResult(reviewing, null);
          });
          if (result.alreadyPassed) return out({ ok: true, alreadyPassed: true }, options.json, "This exact build already passed review. No new review is needed.");
          return out({ ok: true }, options.json, "Review packet submitted. Review starts when the writer is idle.");
        },
      }),
      "review verdict": cliCommand({
        summary: "Record the assigned reviewer's explicit verdict",
        positionals: [{ name: "thread", description: "Writer thread", required: true }],
        options: { verdict: { type: "enum", values: ["pass", "findings"], required: true, description: "Review outcome" }, summary: { type: "string", required: true, description: "Evidence or findings" }, json },
        async run({ positionals, options }, ctx) {
          if (!ctx.threadId) throw new PluginCliError("Run from the assigned reviewer thread.");
          await deps.reviews.verdict(positionals.thread, ctx.threadId, options.verdict, options.summary);
          return out({ ok: true }, options.json, "Review verdict recorded.");
        },
      }),
      "review status": cliCommand({
        summary: "Check an independent review stage",
        positionals: [{ name: "thread", description: "Writer thread", required: true }], options: { json },
        async run({ positionals, options }) {
          const job = await deps.reviews.get(positionals.thread);
          return out({ stage: job?.stage ?? "none", reviewer: job?.reviewer ?? null }, options.json, job?.stage ?? "none");
        },
      }),
      "verification pin": cliCommand({
        summary: "Pin the completed build identity once for a code job",
        positionals: [{ name: "thread", description: "Helper thread ID", required: true }],
        options: { digest: { type: "string", required: true, description: "SHA-256 of installed server entry" }, revision: { type: "string", required: true, description: "Work revision" }, json },
        async run({ positionals, options }) {
          await deps.verification.pinBuild(positionals.thread, { installedDigest: options.digest, revision: options.revision });
          return out({ status: "unverified" }, options.json, "Build identity pinned. Verification is still needed.");
        },
      }),
      "verification repin": cliCommand({
        summary: "Pin a revised build after review findings or a blocked review",
        positionals: [{ name: "thread", description: "Writer thread ID", required: true }],
        options: { digest: { type: "string", required: true, description: "SHA-256 of installed server entry" }, revision: { type: "string", required: true, description: "Revised work revision" }, json },
        async run({ positionals, options }, ctx) {
          if (!ctx.threadId) throw new PluginCliError("Run from the writer thread.");
          await deps.reviews.repin(positionals.thread, ctx.threadId, { installedDigest: options.digest, revision: options.revision });
          return out({ status: "unverified" }, options.json, "Revised build pinned. Submit a new receipt and review packet.");
        },
      }),
      "verification status": cliCommand({
        summary: "Check a code job's receipt and evidence",
        positionals: [{ name: "thread", description: "Helper thread ID", required: true }],
        options: { json },
        async run({ positionals, options }) {
          const status = await deps.verification.status(positionals.thread);
          const job = await deps.verification.getJob(positionals.thread);
          return out({ status, job }, options.json, status);
        },
      }),
      "verification submit": cliCommand({
        summary: "Submit a verification receipt JSON file on the target host",
        positionals: [{ name: "thread", description: "Helper thread ID", required: true }, { name: "file", description: "Absolute receipt JSON path", required: true }],
        options: { machine: { type: "string", required: true, description: "Host ID holding the receipt file" }, json },
        async run({ positionals, options }) {
          if (!isAbsolute(positionals.file)) throw new PluginCliError("Use an absolute receipt path.");
          const file = await bb.sdk.files.read({ hostId: options.machine, path: positionals.file, rootPath: dirname(positionals.file) });
          if (file.sizeBytes > 16384 || file.contentEncoding !== "utf8") throw new PluginCliError("Receipt must be UTF-8 JSON under 16 KB.");
          let receipt: unknown;
          try { receipt = JSON.parse(file.content); } catch { throw new PluginCliError("Receipt is not valid JSON."); }
          await deps.verification.submit(positionals.thread, receipt);
          const status = await deps.verification.status(positionals.thread);
          return out({ status }, options.json, status);
        },
      }),
      "chief ask": cliCommand({
        summary: "Ask the Chief to handle or assign a request from this bot chat. The Chief replies here with bb team tell",
        options: {
          prompt: { type: "string", required: true, stdin: true, description: "What you need from the Chief" },
          "request-id": { type: "string", description: "Stable id so a retry never sends twice (default: derived from this chat and the text)" },
          json,
        },
        async run({ options }, ctx) {
          if (!ctx.threadId || !deps.askChief) throw new PluginCliError("Run this command from the bot chat that needs the Chief.");
          const text = options.prompt.trim();
          if (!text) throw new PluginCliError("The request is empty.", { code: "empty_prompt" });
          const requestId = options["request-id"];
          let result;
          try {
            result = await deps.askChief({ threadId: ctx.threadId, text, ...(requestId ? { requestId } : {}) }, ctx.threadId);
          } catch (error) {
            throw new PluginCliError(error instanceof Error ? error.message : "The Chief could not be reached.", { code: "ask_chief_failed" });
          }
          const line = {
            sent: `Sent to the Chief (${result.chiefThreadId}).`,
            queued: `Queued for the Chief (${result.chiefThreadId}). It will read this after its current turn.`,
            duplicate: "The Chief already has this request. Nothing was sent again.",
            unconfirmed: `Delivery is unconfirmed. Check the Chief’s chat (${result.chiefThreadId}) and queue. Do not retry under a new request id.`,
          }[result.state];
          const response = result.state === "unconfirmed"
            ? { ok: false, ...result, error: {
              code: "ask_chief_unconfirmed",
              message: "BB couldn’t confirm delivery.",
              hint: line,
            } }
            : { ok: true, ...result };
          return { ...out(response, options.json, `${line}\nRequest id: ${result.requestId}`), exitCode: response.ok ? 0 : 1 };
        },
      }),
      score: cliCommand({
        summary: "Weekly message shares and reflex attempts (Monday, India time)",
        options: { days: { type: "integer", min: 1, max: 365, description: "Days to include (default 28)" }, json },
        async run({ options }) {
          if (!deps.reflexes) throw new PluginCliError("Score unavailable.", { code: "score_unavailable" });
          const rows = await deps.reflexes.score(options.days ?? 28);
          return out(rows, options.json, rows.map(row => row.start + " " + row.messages + " messages " +
            Object.entries(row.groups).map(([name, g]) => name + " " + g.count + " (" + ((g.share ?? 0) * 100).toFixed(1) + "%, " + g.reliability + ")").join(", ") +
            " attempts " + JSON.stringify(row.fires)).join("\n") || "No eligible messages.");
        },
      }),
      reflexes: cliCommand({
        summary: "List reflex switches or set one",
        options: { name: { type: "string", description: "short, picture or stop" }, state: { type: "string", description: "on or off" }, json },
        async run({ options }) {
          if (!deps.reflexes) throw new PluginCliError("Reflexes unavailable.", { code: "reflexes_unavailable" });
          const values = await deps.reflexes.switches(options.name, options.state);
          return out(values, options.json, Object.entries(values).map(([name, on]) => name + " " + (on ? "on" : "off")).join("\n"));
        },
      }),
      complete: cliCommand({
        summary: "Run the deterministic pre-review gate for this worker's code task slip and submit for managed review",
        options: {
          base: { type: "string", description: "Explicit git base ref or tree hash" },
          file: { type: "string", repeatable: true, description: "Changed file path relative to repo root (default: read from Git; needs a clean worktree)" },
          "files-json": { type: "string", description: "JSON array of changed file paths relative to repo root" },
          cwd: { type: "string", description: "Repository root path (defaults to current working directory)" },
          picture: { type: "string", description: "Screenshot at $BB_THREAD_STORAGE/<slip-id>.png" },
          "no-picture-reason": { type: "string", description: "Why a screenshot was impossible (reviewed)" },
          summary: { type: "string", description: "Short summary of what was verified" },
          json,
        },
        async run({ options }, ctx) {
          return guard(async () => {
            if (!ctx.threadId) throw new PluginCliError("Run `bb team complete` from the assigned worker thread.", { code: "missing_caller" });
            if (!deps.slips || !deps.completeCodeSlip) throw new PluginCliError("Task slips are unavailable.", { code: "slips_unavailable" });
            const workerIds = deps.resolveThreadChain ? await deps.resolveThreadChain(ctx.threadId) : [ctx.threadId];
            const slip = deps.slips.forWorker(workerIds);
            if (!slip) throw new PluginCliError("No open task slip is assigned to this thread.", { code: "no_slip" });
            if (slip.kind !== "code") throw new PluginCliError("Only code task slips run the pre-review gate.", { code: "not_code_slip" });
            const files = options["files-json"] !== undefined
              ? parseJsonStringArray(options["files-json"], "--files-json")
              : options.file?.length ? options.file : undefined; // BB passes [] when --file is left out.
            const outcome = await deps.completeCodeSlip({ id: slip.id, version: slip.version }, {
              base: options.base,
              files,
              cwd: options.cwd ?? ctx.cwd,
              summary: options.summary, picture: options.picture, reason: options["no-picture-reason"],
            });
            const passed = outcome.slip.state === "reviewing" || outcome.slip.state === "done";
            if (passed) {
              return out({ ok: true, slip: outcome.slip, gate: outcome.gate }, options.json,
                `Pre-review gate passed for slip ${outcome.slip.id}. Local verification and review packet submitted; independent review starts when idle.`);
            }
            const code = outcome.slip.state === "blocked" ? "slip_blocked" :
              outcome.gate?.status === "interrupted" ? "gate_interrupted" :
              outcome.gate?.status === "remote" ? "gate_remote" : "gate_failed";
            const message = outcome.gate?.status === "passed"
              ? outcome.slip.blockedReason || "Review submission needs attention."
              : outcome.gate?.message || outcome.slip.blockedReason || "Pre-review gate failed.";
            const payload = { ok: false, slip: outcome.slip, gate: outcome.gate, error: { code, message } };
            return { ...out(payload, options.json, `${message} (slip ${outcome.slip.id}: ${outcome.slip.state})`), exitCode: 1 };
          });
        },
      }),
      "slip list": cliCommand({
        summary: "List tracked task slips (read-only)",
        options: {
          open: { type: "boolean", description: "Only show open, working, gating, reviewing or blocked slips" },
          json,
        },
        async run({ options }, ctx) {
          return guard(async () => {
            if (!deps.listVisibleSlips) throw new PluginCliError("Task slips are unavailable.", { code: "slips_unavailable" });
            const items = await deps.listVisibleSlips(Boolean(options.open), { threadId: ctx.threadId ?? null, projectId: ctx.projectId ?? null });
            const lines = items.length
              ? items.map((s) => `${s.id}  ${s.state.padEnd(9)} ${s.kind.padEnd(8)} ${s.role.padEnd(12)} worker=${s.workerThread ?? "—"}  rounds=${s.rounds}/${s.maxRounds} turns=${s.turns}/${s.maxTurns}${s.blockedReason ? `  blocked: ${s.blockedReason}` : ""}  ${s.outcome}`)
              : ["No task slips."];
            return out({ ok: true, slips: items }, options.json, lines.join("\n"));
          });
        },
      }),
      "slip open": cliCommand({
        summary: "Open a tracked task slip from the authenticated calling thread (and optionally start a named bot)",
        options: {
          request: { type: "string", required: true, description: "Unique request key" },
          role: { type: "string", required: true, description: "Named bot role" },
          kind: { type: "enum", values: ["code", "paper", "outreach", "plain"], description: "Slip kind (default: plain)" },
          outcome: { type: "string", required: true, description: "Expected outcome" },
          "checks-json": { type: "string", required: true, description: "JSON array of finish checks" },
          "user-words": { type: "string", description: "The user's exact words (defaults to outcome)" },
          deadline: { type: "string", description: "Deadline (e.g. 2h or ISO timestamp). Information only: work carries on after it" },
          "max-rounds": { type: "integer", min: 1, max: Number.MAX_SAFE_INTEGER, description: "Review rounds (code capped at 3, others 1-5, default 3)" },
          "max-turns": { type: "integer", min: 1, max: 200, description: "Max turns (1-200, default 20)" },
          start: { type: "boolean", description: "Bind and start a named bot immediately" },
          base: { type: "string", description: "Git base ref for code pre-review gate" },
          "verify-provider": { type: "string", description: "Expected provider to verify (code jobs)" },
          "verify-bot": { type: "string", description: "Expected bot to verify (code jobs)" },
          "verify-plugin": { type: "string", description: "Expected installed plugin ID (code jobs)" },
          "verify-thread": { type: "string", description: "Target bot thread (code jobs)" },
          "verify-host": { type: "string", description: "Host ID holding the installed build (code jobs)" },
          "verify-install": { type: "string", description: "Absolute installed build identity path (code jobs)" },
          "verify-digest": { type: "string", description: "SHA-256 of installed build (code jobs)" },
          "verify-revision": { type: "string", description: "Expected work revision (code jobs)" },
          json,
        },
        async run({ options }, ctx) {
          return guard(async () => {
            if (!ctx.threadId) throw new PluginCliError("Run `bb team slip open` from the owning thread.", { code: "missing_caller" });
            if (!deps.startPlainSlip || !deps.startCodeSlip) throw new PluginCliError("Task slips are unavailable.", { code: "slips_unavailable" });
            const kind = options.kind ?? "plain";
            const checks = parseJsonStringArray(options["checks-json"], "--checks-json");
            const deadline = parseDeadline(options.deadline);
            const slipInput: OpenSlip = {
              requestKey: options.request,
              role: options.role,
              kind,
              userWords: options["user-words"]?.trim() || options.outcome,
              outcome: options.outcome,
              checks,
              deadline,
              ...(options["max-rounds"] !== undefined ? { maxRounds: Number(options["max-rounds"]) } : {}),
              ...(options["max-turns"] !== undefined ? { maxTurns: Number(options["max-turns"]) } : {}),
            };
            if (kind === "code" && options.start) {
              const parsedTarget = jobTarget.safeParse({
                provider: options["verify-provider"], bot: options["verify-bot"], targetThreadId: options["verify-thread"],
                hostId: options["verify-host"], pluginId: options["verify-plugin"], installPath: options["verify-install"],
                installedDigest: options["verify-digest"], revision: options["verify-revision"],
              });
              if (!parsedTarget.success) throw new PluginCliError("Starting a code slip requires --verify-provider, --verify-bot, --verify-host, --verify-plugin and --verify-install.");
              const slip = await deps.startCodeSlip({ ...slipInput, kind: "code" }, {
                projectId: ctx.projectId, cwd: ctx.cwd, base: options.base, verificationTarget: parsedTarget.data,
              });
              return out({ ok: true, slip }, options.json, `Opened and started code slip ${slip.id} on ${slip.workerThread ?? "pending"}.`);
            }
            const slip = await deps.startPlainSlip(slipInput, Boolean(options.start), { projectId: ctx.projectId });
            return out({ ok: true, slip }, options.json, `Slip ${slip.id}: ${slip.state}${slip.workerThread ? ` (worker ${slip.workerThread})` : ""}.`);
          });
        },
      }),
      "slip start": cliCommand({
        summary: "Attach an existing worker or start a named bot on an existing open task slip (owner only)",
        positionals: [{ name: "id", description: "Slip id", required: true }],
        options: {
          worker: { type: "string", description: "Existing worker thread id to reconcile without starting a duplicate" },
          role: { type: "string", description: "Named bot role to start when no live worker exists" },
          kind: { type: "enum", values: ["code", "paper", "outreach", "plain"], description: "Slip kind (upgrades plain only)" },
          deadline: { type: "string", description: "Optional updated future deadline (e.g. 2h or ISO timestamp)" },
          prompt: { type: "string", stdin: true, description: "Optional prompt when starting a new named bot" },
          title: { type: "string", description: "Optional thread title when starting a new named bot" },
          provider: { type: "string", description: "Optional provider when starting a new named bot" },
          model: { type: "string", description: "Optional model when starting a new named bot" },
          "reasoning-level": { type: "string", description: "Optional reasoning level when starting a new named bot" },
          "permission-mode": { type: "enum", values: permissionMode.options, description: "Optional permission mode" },
          base: { type: "string", description: "Git base ref for code pre-review gate" },
          "verify-provider": { type: "string", description: "Expected provider to verify (code jobs)" },
          "verify-bot": { type: "string", description: "Expected bot to verify (code jobs)" },
          "verify-plugin": { type: "string", description: "Expected installed plugin ID (code jobs)" },
          "verify-thread": { type: "string", description: "Target bot thread (code jobs)" },
          "verify-host": { type: "string", description: "Host ID holding the installed build (code jobs)" },
          "verify-install": { type: "string", description: "Absolute installed build identity path (code jobs)" },
          "verify-digest": { type: "string", description: "SHA-256 of installed build (code jobs)" },
          "verify-revision": { type: "string", description: "Expected work revision (code jobs)" },
          json,
        },
        async run({ positionals, options }, ctx) {
          return guard(async () => {
            if (!ctx.threadId) throw new PluginCliError("Run `bb team slip start` from the owning thread.", { code: "missing_caller" });
            if (!deps.startExistingSlip) throw new PluginCliError("Task slips are unavailable.", { code: "slips_unavailable" });
            const targetFields = [
              options["verify-provider"], options["verify-bot"], options["verify-thread"], options["verify-host"],
              options["verify-plugin"], options["verify-install"], options["verify-digest"], options["verify-revision"],
            ];
            const parsedTarget = targetFields.some(Boolean)
              ? jobTarget.safeParse({
                provider: options["verify-provider"], bot: options["verify-bot"], targetThreadId: options["verify-thread"],
                hostId: options["verify-host"], pluginId: options["verify-plugin"], installPath: options["verify-install"],
                installedDigest: options["verify-digest"], revision: options["verify-revision"],
              })
              : null;
            if (parsedTarget && !parsedTarget.success) {
              throw new PluginCliError("Code jobs require --verify-provider, --verify-bot, --verify-host, --verify-plugin and --verify-install.");
            }
            const slip = await deps.startExistingSlip(positionals.id, {
              ...(options.deadline !== undefined ? { deadline: parseDeadline(options.deadline) } : {}),
              worker: options.worker,
              role: options.role,
              kind: options.kind,
              meta: {
                prompt: options.prompt,
                title: options.title,
                providerId: options.provider,
                model: options.model,
                reasoningLevel: options["reasoning-level"],
                permissionMode: options["permission-mode"],
                projectId: ctx.projectId,
                cwd: ctx.cwd,
                base: options.base,
                verificationTarget: parsedTarget?.success ? parsedTarget.data : undefined,
              },
            });
            return out({ ok: true, slip }, options.json, `Started slip ${slip.id} (${slip.state}) on ${slip.workerThread ?? "pending"}.`);
          });
        },
      }),
      "slip resume": cliCommand({
        summary: "Resume a blocked task slip with a new future deadline, reconciling or assigning a worker when unassigned (owner only)",
        positionals: [{ name: "id", description: "Slip id", required: true }],
        options: {
          deadline: { type: "string", required: true, description: "New future deadline (e.g. 2h or ISO timestamp)" },
          worker: { type: "string", description: "Existing worker thread id to reconcile without starting a duplicate" },
          role: { type: "string", description: "Named bot role to start when no live worker exists" },
          kind: { type: "enum", values: ["code", "paper", "outreach", "plain"], description: "Slip kind (upgrades plain only)" },
          prompt: { type: "string", stdin: true, description: "Optional prompt when starting a new named bot" },
          title: { type: "string", description: "Optional thread title when starting a new named bot" },
          provider: { type: "string", description: "Optional provider when starting a new named bot" },
          model: { type: "string", description: "Optional model when starting a new named bot" },
          "reasoning-level": { type: "string", description: "Optional reasoning level when starting a new named bot" },
          "permission-mode": { type: "enum", values: permissionMode.options, description: "Optional permission mode" },
          base: { type: "string", description: "Git base ref for code pre-review gate" },
          "verify-provider": { type: "string", description: "Expected provider to verify (code jobs)" },
          "verify-bot": { type: "string", description: "Expected bot to verify (code jobs)" },
          "verify-plugin": { type: "string", description: "Expected installed plugin ID (code jobs)" },
          "verify-thread": { type: "string", description: "Target bot thread (code jobs)" },
          "verify-host": { type: "string", description: "Host ID holding the installed build (code jobs)" },
          "verify-install": { type: "string", description: "Absolute installed build identity path (code jobs)" },
          "verify-digest": { type: "string", description: "SHA-256 of installed build (code jobs)" },
          "verify-revision": { type: "string", description: "Expected work revision (code jobs)" },
          json,
        },
        async run({ positionals, options }, ctx) {
          return guard(async () => {
            if (!ctx.threadId) throw new PluginCliError("Run `bb team slip resume` from the owning thread.", { code: "missing_caller" });
            if (!deps.resumeSlip) throw new PluginCliError("Task slips are unavailable.", { code: "slips_unavailable" });
            const targetFields = [
              options["verify-provider"], options["verify-bot"], options["verify-thread"], options["verify-host"],
              options["verify-plugin"], options["verify-install"], options["verify-digest"], options["verify-revision"],
            ];
            const parsedTarget = targetFields.some(Boolean)
              ? jobTarget.safeParse({
                provider: options["verify-provider"], bot: options["verify-bot"], targetThreadId: options["verify-thread"],
                hostId: options["verify-host"], pluginId: options["verify-plugin"], installPath: options["verify-install"],
                installedDigest: options["verify-digest"], revision: options["verify-revision"],
              })
              : null;
            if (parsedTarget && !parsedTarget.success) {
              throw new PluginCliError("Code jobs require --verify-provider, --verify-bot, --verify-host, --verify-plugin and --verify-install.");
            }
            const deadline = parseDeadline(options.deadline);
            const slip = await deps.resumeSlip(positionals.id, {
              deadline,
              worker: options.worker,
              role: options.role,
              kind: options.kind,
              meta: {
                prompt: options.prompt,
                title: options.title,
                providerId: options.provider,
                model: options.model,
                reasoningLevel: options["reasoning-level"],
                permissionMode: options["permission-mode"],
                projectId: ctx.projectId,
                cwd: ctx.cwd,
                base: options.base,
                verificationTarget: parsedTarget?.success ? parsedTarget.data : undefined,
              },
            });
            return out({ ok: true, slip }, options.json, `Resumed slip ${slip.id} (${slip.state}) on ${slip.workerThread ?? "pending"}, deadline ${new Date(slip.deadline).toISOString()}.`);
          });
        },
      }),
      "slip finish": cliCommand({
        summary: "Mark a working task slip done with concrete proof after required review and verification (owner only)",
        positionals: [{ name: "id", description: "Slip id", required: true }],
        options: {
          proof: { type: "string", required: true, repeatable: true, description: "Concrete verification proof or artifact reference" },
          json,
        },
        async run({ positionals, options }, ctx) {
          return guard(async () => {
            if (!ctx.threadId) throw new PluginCliError("Run `bb team slip finish` from the owning thread.", { code: "missing_caller" });
            if (!deps.finishSlip) throw new PluginCliError("Task slips are unavailable.", { code: "slips_unavailable" });
            const slip = await deps.finishSlip(positionals.id, options.proof);
            return out({ ok: true, slip }, options.json, `Finished slip ${slip.id} (${slip.state}).`);
          });
        },
      }),
      "slip cancel": cliCommand({
        summary: "Cancel a task slip and stop its worker if active (owner only)",
        positionals: [{ name: "id", description: "Slip id", required: true }],
        options: { json },
        async run({ positionals, options }, ctx) {
          return guard(async () => {
            if (!ctx.threadId) throw new PluginCliError("Run `bb team slip cancel` from the owning thread.", { code: "missing_caller" });
            if (!deps.cancelSlip) throw new PluginCliError("Task slips are unavailable.", { code: "slips_unavailable" });
            const { slip, workerStopped } = await deps.cancelSlip(positionals.id);
            return out({ ok: true, slip, workerStopped }, options.json,
              `Cancelled slip ${slip.id}.${workerStopped ? ` Stopped worker ${slip.workerThread}.` : ""}`);
          });
        },
      }),
      drain: cliCommand({
        summary: "Hold plugin sends and wait until active workers and reviewers finish before a reload",
        options: {
          timeout: { type: "string", description: "Wait limit such as 10m or 30s (default: 15s)" },
          json,
        },
        async run({ options }) {
          return guard(async () => {
            if (!deps.drain) throw new PluginCliError("Team drain is unavailable.", { code: "drain_unavailable" });
            const result = await deps.drain.drain(options.timeout);
            const ok = result.status === "ready";
            const text = ok ? "ready" : `${result.status}: busy chats ${result.busy.length ? result.busy.join(", ") : "(none)"}`;
            return { ...out({ ok, ...result }, options.json, text), exitCode: ok ? 0 : 1 };
          });
        },
      }),
      "loop start": cliCommand({
        summary: "Start a closed-loop workflow: code routes to named bots + slips + gate + review; draft/research routes to validated BB workflows",
        positionals: [{ name: "recipe", description: "Draft/research recipes and required slots: " + recipeHelp, required: false }],
        options: {
          kind: { type: "enum", values: ["code", "draft", "research"], required: true, description: "Loop kind: code, draft, or research" },
          role: { type: "string", repeatable: true, description: "Bot role: for code pass role name (e.g. Builder); for draft/research pass slot=BotName for each slot in " + recipeHelp },
          execution: { type: "string", repeatable: true, description: "Optional per-slot execution for draft/research: slot=provider:model[:reasoning]" },
          request: { type: "string", description: "Stable request key (required for --kind code)" },
          "user-words": { type: "string", required: true, description: "The user's exact words" },
          outcome: { type: "string", required: true, description: "Expected outcome" },
          "checks-json": { type: "string", required: true, description: "JSON array of finish checks" },
          deadline: { type: "string", description: "Deadline for code slip (e.g. 2h or ISO timestamp). Information only: work carries on after it" },
          "max-rounds": { type: "integer", min: 1, max: Number.MAX_SAFE_INTEGER, description: "Review rounds for code (cap 3) or execution-loop (cap 5, default 3)" },
          "max-turns": { type: "integer", min: 1, max: 200, description: "Max worker turns for code slip (1-200, default 20)" },
          prompt: { type: "string", stdin: true, description: "Optional detailed prompt for --kind code" },
          title: { type: "string", description: "Optional thread title for --kind code" },
          provider: { type: "string", description: "Optional provider for --kind code" },
          model: { type: "string", description: "Optional model for --kind code" },
          "reasoning-level": { type: "string", description: "Optional reasoning level for --kind code" },
          "permission-mode": { type: "enum", values: permissionMode.options, description: "Optional permission mode for --kind code" },
          base: { type: "string", description: "Optional explicit git base for --kind code" },
          "verify-provider": { type: "string", description: "Expected provider to verify (--kind code)" },
          "verify-bot": { type: "string", description: "Expected bot to verify (--kind code)" },
          "verify-plugin": { type: "string", description: "Expected installed plugin ID (--kind code)" },
          "verify-thread": { type: "string", description: "Target bot thread (--kind code)" },
          "verify-host": { type: "string", description: "Host ID holding the installed build (--kind code)" },
          "verify-install": { type: "string", description: "Absolute installed build identity path (--kind code)" },
          "verify-digest": { type: "string", description: "SHA-256 of installed build (--kind code)" },
          "verify-revision": { type: "string", description: "Expected work revision (--kind code)" },
          json,
        },
        async run({ positionals, options }, ctx) {
          return guard(async () => {
            if (!deps.startWorkflowLoop) throw new PluginCliError("Workflow loops are unavailable.", { code: "loops_unavailable" });
            const checks = parseJsonStringArray(options["checks-json"], "--checks-json");
            if (options.kind === "code") {
              if (positionals.recipe !== undefined || options.execution?.length || (options.role?.length ?? 0) > 1)
                throw new PluginCliError("Code jobs take one named bot and no workflow recipe or slot selections.");
              if (!ctx.threadId) throw new PluginCliError("Run `bb team loop start --kind code` from the owning thread.", { code: "missing_caller" });
              const role = options.role?.[0]?.trim();
              if (!role || role.includes("=")) throw new PluginCliError("Pass --role <BotName> for --kind code.", { code: "invalid_role" });
              const requestKey =
                options.request?.trim() || `loop:${ctx.threadId}:${Date.now()}`;
              const parsedTarget = jobTarget.safeParse({
                provider: options["verify-provider"], bot: options["verify-bot"], targetThreadId: options["verify-thread"],
                hostId: options["verify-host"], pluginId: options["verify-plugin"], installPath: options["verify-install"],
                installedDigest: options["verify-digest"], revision: options["verify-revision"],
              });
              if (!parsedTarget.success) {
                throw new PluginCliError("Code loops require --verify-provider, --verify-bot, --verify-host, --verify-plugin and --verify-install.");
              }
              const slip = await deps.startWorkflowLoop({
                kind: "code",
                requestKey,
                role,
                userWords: options["user-words"],
                outcome: options.outcome,
                checks,
                deadline: parseDeadline(options.deadline),
                ...(options["max-rounds"] !== undefined ? { maxRounds: Number(options["max-rounds"]) } : {}),
                ...(options["max-turns"] !== undefined ? { maxTurns: Number(options["max-turns"]) } : {}),
              }, {
                code: {
                  prompt: options.prompt,
                  title: options.title,
                  providerId: options.provider,
                  model: options.model,
                  reasoningLevel: options["reasoning-level"],
                  permissionMode: options["permission-mode"],
                  projectId: ctx.projectId,
                  verificationTarget: parsedTarget.data,
                  base: options.base,
                  cwd: ctx.cwd,
                },
              }) as TaskSlip;
              const card = slip.workerThread ? `::${RESULT_CARD_DIRECTIVE_NAME}{thread="${slip.workerThread}"}` : null;
              return out({ ok: true, kind: "code", slip, ...(card ? { card } : {}) }, options.json,
                `Started code loop slip ${slip.id} (${slip.state}) on ${slip.role}${slip.workerThread ? ` (${slip.workerThread})` : ""}.`);
            }
            const recipe = positionals.recipe as (typeof LOOP_RECIPES)[number] | undefined;
            if (!recipe || !LOOP_RECIPES.includes(recipe)) {
              throw new PluginCliError(`Choose a recipe: ${LOOP_RECIPES.join(", ")}.`, { code: "invalid_recipe" });
            }
            const picks = parseSlotMap(options.role, "--role");
            const execution = parseExecutionMap(options.execution);
            const issue = recipeInputError({ recipe, picks, execution, maxRounds: options["max-rounds"] });
            if (issue) throw new PluginCliError(issue, { code: "invalid_option" });
            const run = await deps.startWorkflowLoop({
              kind: options.kind,
              recipe,
              picks,
              ...(execution ? { execution } : {}),
              userWords: options["user-words"],
              outcome: options.outcome,
              checks,
              ...(options["max-rounds"] !== undefined ? { maxRounds: Number(options["max-rounds"]) } : {}),
            }, {
              workflow: { projectId: ctx.projectId, cwd: ctx.cwd },
            });
            const directive = run && typeof run === "object" && "previewDirective" in run && typeof (run as { previewDirective?: unknown }).previewDirective === "string"
              ? (run as { previewDirective: string }).previewDirective
              : null;
            return out({ ok: true, kind: options.kind, recipe, run }, options.json,
              `Started ${options.kind} workflow loop (${recipe}).${directive ? `\n${directive}` : ""}`);
          });
        },
      }),
      "chief show": cliCommand({
        summary: "Show which thread is the Chief",
        options: { json },
        async run({ options }) {
          return guard(async () => {
            const boss = await chief();
            const label = boss ? `${boss.title} (${boss.id})${boss.pinned ? "" : " — first parent thread, not pinned"}` : "No Chief yet.";
            return out({ chief: boss }, options.json, label);
          });
        },
      }),
      "chief set": cliCommand({
        summary: "Make a thread the Chief (also marks it as a parent thread)",
        positionals: [{ name: "thread", description: "Thread id", required: true }],
        options: { json },
        async run({ positionals, options }) {
          return guard(async () => {
            const thread = await threadInfo(positionals.thread);
            await deps.markParent(thread.id);
            await deps.coordinator.set(thread.id);
            return out({ ok: true, chief: thread }, options.json, `${thread.title} is now the Chief.`);
          });
        },
      }),
      "chief switch": cliCommand({
        summary: "Move the Chief to another model. Helpers and open questions follow; earlier chats stay as history in the same chat",
        options: {
          target: { type: "enum", values: MODEL_TARGETS.map((target) => target.id), description: MODEL_TARGETS.map((target) => `${target.id} = ${target.label}`).join(", ") },
          provider: { type: "string", description: "Provider id instead of --target, e.g. codex" },
          model: { type: "string", description: "Model id with --provider, e.g. gpt-6.3-astra" },
          "reasoning-level": { type: "string", description: "low, medium, high, xhigh, max" },
          json,
        },
        constraints: [{ kind: "exactly-one", options: ["target", "provider"] }, { kind: "requires", option: "model", needs: ["provider"] }],
        async run({ options }, ctx) {
          return guard(async () => {
            const preset = MODEL_TARGETS.find((target) => target.id === (options.target as ModelTargetId | undefined));
            const providerId = options.provider ?? preset?.providerId;
            if (!providerId) throw new PluginCliError("Pick a model to switch to.", { code: "missing_target", hint: `Use one of: ${MODEL_TARGETS.map((target) => target.id).join(", ")}, or --provider/--model.` });
            const result = await deps.coordinator.switchModel({ threadId: ctx.threadId, providerId, model: options.model ?? preset?.model, reasoningLevel: options["reasoning-level"] });
            return out({ ok: true, ...result }, options.json, result.inPlace
              ? "The Chief's model changed in the same chat."
              : `The Chief continues in ${result.chiefThreadId} (was ${result.previousChiefThreadId}). Helpers and open questions moved with it.`);
          });
        },
      }),
      "chief health": cliCommand({
        summary: "Show whether the selected provider's usage can be scoped to a new execution",
        options: { provider: { type: "string", description: "Provider id, for example codex", required: true }, json },
        async run({ options }) {
          return guard(async () => {
            const health = await routingHealth(bb, options.provider);
            return out(health, options.json, `Provider health: ${health.status}. ${health.reason}`);
          });
        },
      }),
      "chief history": cliCommand({
        summary: "Show the Chief's linked chat, oldest part first",
        options: { json },
        async run({ options }) {
          return guard(async () => {
            const history = await deps.coordinator.history();
            return out(history, options.json, history.current
              ? history.chain.map((part) => `${part.threadId === history.current ? "* " : "  "}${part.threadId}  ${part.providerId}${part.model ? ` · ${part.model}` : ""}`).join("\n")
              : "No Chief yet.");
          });
        },
      }),
      "chief unset": cliCommand({
        summary: "Stop pinning a Chief; CrystalBot falls back to the first parent thread",
        options: { json },
        async run({ options }) {
          return guard(async () => {
            await deps.coordinator.set(null);
            return out({ ok: true }, options.json, "Chief unpinned; the first parent thread is used.");
          });
        },
      }),
      "chief migrate": cliCommand({
        summary: "Move the Chief onto a normal bot record. Dry run by default; --apply writes, --undo restores the exact previous keys",
        options: {
          apply: { type: "boolean", description: "Write the planned keys" },
          undo: { type: "boolean", description: "Remove only the keys the migration created. Run before going back to an older build" },
          json,
        },
        async run({ options }) {
          return guard(async () => {
            if (options.apply && options.undo) throw new PluginCliError("Pick --apply or --undo, not both.", { code: "invalid_options" });
            const result = await deps.coordinator.migrate(options.apply ? "apply" : options.undo ? "undo" : "dry-run");
            return out(result, options.json, result.summary);
          });
        },
      }),
      mode: cliCommand({
        summary: "Confirm the CrystalBot sidebar (legacy command)",
        positionals: [{ name: "mode", description: "simple", required: true }],
        options: { json },
        async run({ positionals, options }) {
          return guard(async () => {
            if (positionals.mode.toLowerCase() !== "simple") throw new PluginCliError("CrystalBot now has one sidebar.", { code: "invalid_mode" });
            return out({ ok: true, mode: "simple" }, options.json, "CrystalBot sidebar is active.");
          });
        },
      }),
      animations: cliCommand({
        summary: "Turn sidebar animations on or off (reduced-motion is always respected)",
        positionals: [{ name: "state", description: "on or off", required: true }],
        options: { json },
        async run({ positionals, options }) {
          return guard(async () => {
            const state = positionals.state.toLowerCase();
            if (state !== "on" && state !== "off") throw new PluginCliError(`Use on or off, not "${positionals.state}".`, { code: "invalid_state" });
            await deps.setSettings({ animations: state === "on" });
            return out({ ok: true, animations: state === "on" }, options.json, `Animations ${state}.`);
          });
        },
      }),
      settings: cliCommand({
        summary: "Show CrystalBot settings",
        options: { json },
        async run({ options }) {
          return guard(async () => {
            const settings = await deps.getSettings();
            return out(settings, options.json, `animations=${settings.animations} chief=${settings.simpleModeChief || "(first parent thread)"}`);
          });
        },
      }),
      peek: cliCommand({
        summary: "Print the link to a role's overview page (current task, results, threads)",
        positionals: [{ name: "role", description: "Role name", required: true }],
        options: { json },
        async run({ positionals, options }) {
          return guard(async () => {
            const role = await team.requireRole(positionals.role);
            const path = `/plugins/${bb.pluginId}/agent/${encodeURIComponent(role.name)}`;
            return out({ role: role.name, path }, options.json, `Open in bb: ${path}`);
          });
        },
      }),
      card: cliCommand({
        summary: "Print the result-card line the Chief puts in its reply for a helper thread",
        positionals: [{ name: "thread", description: "Helper thread id", required: true }],
        options: { json },
        async run({ positionals, options }) {
          return guard(async () => {
            const thread = await threadInfo(positionals.thread);
            const card = `::${RESULT_CARD_DIRECTIVE_NAME}{thread="${thread.id}"}`;
            return out({ threadId: thread.id, card }, options.json, card);
          });
        },
      }),
    },
  });

  bb.cli.register({
    ...cli,
    run(argv, ctx) {
      const execute = () => {
        // Keep the documented bot-first spelling for callers outside a bot chat.
        const [command, bot, action, ...rest] = argv;
        if (command === "learn" && bot && !learningActions.includes(bot) && !bot.startsWith("-") && action && learningActions.includes(action)) {
          return cli.run([command, action, "--bot", bot, ...rest], ctx);
        }
        return cli.run(argv, ctx);
      };
      return deps.withCaller ? deps.withCaller(ctx?.threadId ?? null, execute) : execute();
    },
  });
}
