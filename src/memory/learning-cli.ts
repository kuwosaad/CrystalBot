import { cliCommand, PluginCliError, type BbPluginApi, type PluginCliContext } from "@get-bb/plugin-sdk";
import { dirname, isAbsolute, resolve } from "node:path";
import { ZodError } from "zod";
import { conceptLevel } from "./learning-contract";
import { LearningError, type LearningStore } from "./learning-store";
import { TeamError } from "../team/team-store";

export const learningActions = ["show", "next", "log", "route", "concept", "park", "import"];

const bot = { type: "string", description: "Bot name when running outside its chat" } as const;
const step = { type: "integer", min: 1, max: 30, description: "New current route step, numbered from 1" } as const;
const complete = { type: "boolean", description: "Mark the previous current step done when it was mastered" } as const;
const json = { type: "boolean", description: "Print machine-readable JSON" } as const;
const required = (description: string) => ({ type: "string", required: true, description } as const);
const question = required("Exact question to save");
const firstMove = required("A concrete first step for the learner");

async function result<T>(work: () => Promise<T>, asJson: boolean | undefined, format: (value: T) => string) {
  try {
    const value = await work();
    return { exitCode: 0, stdout: `${asJson ? JSON.stringify(value, null, 2) : format(value)}\n` };
  } catch (error) {
    if (error instanceof TeamError || error instanceof LearningError) {
      throw new PluginCliError(error.message, { code: error.code });
    }
    if (error instanceof ZodError) {
      const issue = error.issues[0];
      const path = issue.path.join(".");
      throw new PluginCliError(`${path ? `${path}: ` : ""}${issue.message}`, { code: "invalid_learning_data" });
    }
    throw error;
  }
}

async function readSeed(bb: BbPluginApi, file: string, hostId: string | undefined, ctx: PluginCliContext): Promise<unknown> {
  if (!isAbsolute(file) && !ctx.cwd) {
    throw new PluginCliError("Pass an absolute file path.", { code: "absolute_path_required" });
  }
  const path = isAbsolute(file) ? file : resolve(ctx.cwd ?? "", file);
  if (!hostId && ctx.threadId) {
    const thread = await bb.sdk.threads.get({ threadId: ctx.threadId, signal: ctx.signal });
    if (thread?.environmentId) {
      const environment = await bb.sdk.environments.get({ environmentId: thread.environmentId, signal: ctx.signal });
      hostId = environment?.hostId ?? undefined;
    }
  }
  const fileData = await bb.sdk.files.read({ path, rootPath: dirname(path), hostId, signal: ctx.signal });
  if (fileData.sizeBytes > 512 * 1024 || fileData.contentEncoding !== "utf8") {
    throw new PluginCliError("Use a UTF-8 JSON file up to 512 KB.", { code: "invalid_seed_file" });
  }
  try {
    return JSON.parse(fileData.content);
  } catch {
    throw new PluginCliError("The learning seed file isn't valid JSON.", { code: "invalid_seed_file" });
  }
}

async function sessionSource(bb: BbPluginApi, ctx: PluginCliContext) {
  if (!ctx.threadId) return undefined;
  const history = await bb.sdk.threads.promptHistory({ threadId: ctx.threadId, limit: "20", signal: ctx.signal }).catch(() => []);
  const latest = history.find(({ input }) => input.some((part) =>
    part.type !== "text" || (part.visibility !== "agent-only" && !/^done for today[.!]?$/i.test(part.text.trim()))
  )) ?? history.at(-1);
  return latest ? `${ctx.threadId}:${latest.id}` : undefined;
}

export function learningCommands(bb: BbPluginApi, learning: LearningStore) {
  return {
    learn: cliCommand({
      summary: "Read or update a bot's learning record",
      description: "Use bb team learn <show|next|log|route|concept|park|import> in the bot chat, or insert <bot> before the action from another chat.",
      async run({ help }) { return { exitCode: 0, stdout: help }; },
    }),
    "learn show": cliCommand({
      summary: "Read the next question, current route step and recent slips. Use --all for the full record.",
      options: { bot, json, all: { type: "boolean", description: "Include full learning history" } },
      run: ({ options }, ctx) => result(async () => {
        const { role, enabled, record } = await learning.show(await learning.resolveBot(options.bot, ctx.threadId));
        return { role, enabled, ...learning.summary(record), ...(options.all ? { record } : {}) };
      }, options.json, ({ role, enabled, next, currentStep, recentSlips, daysSinceLastVisit, record }) => [
        `${role} · Learning ${enabled ? "on" : "off"}`,
        ...(next ? [`Next: ${next.question}`, `First move: ${next.firstMove}`] : ["No saved question."]),
        ...(currentStep ? [`Current step ${currentStep.step}: ${currentStep.title}`] : []),
        ...(daysSinceLastVisit === null ? [] : [`Days since last visit: ${daysSinceLastVisit}`]),
        ...recentSlips.map((item) => `Slip ${item.id}: ${item.text} (${item.count})`),
        ...(record ? [
          "Route", ...record.route.map((item, index) => `  ${index + 1}. ${item.status} · ${item.title}`),
          "Concepts", ...record.concepts.map((item) => `  ${item.id} · ${item.title} · ${item.level} · ${item.evidence}`),
          "Slips", ...record.slips.map((item) => `  ${item.id ?? ""} ${item.text} (${item.count}, last seen ${item.lastSeen})`),
          "Sessions", ...record.sessions.map((item) => `  ${item.date} · ${item.topic}${item.attempt === false ? " · No attempt" : ""}${item.right ? ` · ${item.right}` : ""}${item.slips.length ? ` · Slips: ${item.slips.join(", ")}` : ""}`),
          "Parked questions", ...record.parked.map((item) => `  ${item.date} · ${item.question}`),
        ] : []),
      ].join("\n")),
    }),
    "learn next": cliCommand({
      summary: "Set the question and first step for the next visit",
      options: { bot, question, "first-move": firstMove, json },
      run: ({ options }, ctx) => result(
        async () => learning.next(await learning.resolveBot(options.bot, ctx.threadId), options.question, options["first-move"]), options.json, (next) => `Next: ${next.question}`,
      ),
    }),
    "learn log": cliCommand({
      summary: "Save one session and its next move. Omit --next to keep the whole saved question verbatim.",
      options: {
        bot, topic: required("Topic covered"), right: { type: "string", description: "What the learner actually got right, if anything" },
        "no-attempt": { type: "boolean", description: "Record a visit without an independent attempt" },
        slip: { type: "string", repeatable: true, description: "Observed slip ID (repeat up to 10 times)" },
        next: { type: "string", description: "New, self-contained question, only when moving to a different exercise" },
        "first-move": { ...firstMove, required: false }, step, complete, json,
      },
      run: ({ options }, ctx) => result(async () => {
        const role = await learning.resolveBot(options.bot, ctx.threadId);
        return learning.log(role, {
          topic: options.topic, right: options.right, noAttempt: options["no-attempt"], slips: options.slip,
          next: options.next, firstMove: options["first-move"], step: options.step, complete: options.complete,
          source: await sessionSource(bb, ctx),
        });
      }, options.json, ({ session, next, duplicate }) => [
        duplicate ? "Already saved this session." : `Saved ${session.topic}${session.attempt === false ? " (no attempt)" : ""}.`,
        ...(next ? [`Next: ${next.question}`] : []),
      ].join(" ")),
    }),
    "learn route": cliCommand({
      summary: "Set the current step of the learning route",
      options: { bot, step: { ...step, required: true }, complete, json },
      run: ({ options }, ctx) => result(
        async () => learning.route(await learning.resolveBot(options.bot, ctx.threadId), options.step, options.complete ?? false),
        options.json, (entry) => `Current step ${entry.step}: ${entry.title}`,
      ),
    }),
    "learn concept": cliCommand({
      summary: "Update a concept level with one line of evidence",
      positionals: [{ name: "id", description: "Concept ID, e.g. chain-rule", required: true }],
      options: {
        bot, level: { type: "enum", values: conceptLevel.options, required: true, description: "Current level" },
        evidence: required("What the learner did that supports this level"), json,
      },
      run: ({ positionals, options }, ctx) => result(
        async () => learning.concept(await learning.resolveBot(options.bot, ctx.threadId), positionals.id, options.level, options.evidence),
        options.json, (entry) => `Saved ${entry.title} as ${entry.level}.`,
      ),
    }),
    "learn park": cliCommand({
      summary: "Save a question to come back to",
      options: { bot, question, json },
      run: ({ options }, ctx) => result(
        async () => learning.park(await learning.resolveBot(options.bot, ctx.threadId), options.question), options.json, (entry) => `Parked: ${entry.question}`,
      ),
    }),
    "learn import": cliCommand({
      summary: "Seed a bot's learning record once from a JSON file",
      positionals: [{ name: "file", description: "Path to the UTF-8 seed JSON file", required: true }],
      options: { bot, machine: { type: "string", description: "Host ID that holds the file, if different from the current thread or primary host" }, json },
      run: ({ positionals, options }, ctx) => result(
        async () => learning.import(await learning.resolveBot(options.bot, ctx.threadId), await readSeed(bb, positionals.file, options.machine, ctx)),
        options.json, () => "Saved the learning record.",
      ),
    }),
  };
}
