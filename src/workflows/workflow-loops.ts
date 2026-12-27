import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { OpenSlip, SlipRef, TaskSlip } from "./task-slips-contract";
import type { createTaskSlips } from "./task-slips";
import { sensitive, type runPreReviewGate } from "./pre-review-gate";

const slots = {
  "writer-reviewer": ["writer", "reviewer"],
  "plan-build-verify": ["planner", "builder", "verifier"],
  "fanout-synthesize": ["worker", "checker", "writer"],
} as const;
type Recipe = keyof typeof slots;
type Execution = { providerId: string; model?: string; reasoningLevel?: string };
type Role = { name: string; description: string; execution?: Execution };
type NonCode = Pick<OpenSlip, "userWords" | "outcome" | "checks" | "maxRounds"> & {
  kind: "draft" | "research"; recipe: Recipe; picks: Record<string, string>;
  execution?: Record<string, Execution>; parts?: string[];
};
type Code = OpenSlip & { kind: "code" };
type Gate = Awaited<ReturnType<typeof runPreReviewGate>>;
type Passed = Extract<Gate, { status: "passed" }>;
export interface LoopDeps {
  recipeDir: string;
  requireRole(name: string): Promise<Role>;
  roleBriefing(role: Role): Promise<{ text: string }>;
  /** For a role with no saved or requested choice. Null uses the starting chat's own provider and model. */
  automaticExecution(): Promise<Execution | null>;
  validate(script: string): Promise<boolean>;
  run(script: string, args: object): Promise<unknown>;
  slips: ReturnType<typeof createTaskSlips>;
  // Reserve the named bot idempotently by slip id. Dispatch only after binding.
  reserveNamedCodeBot(slip: TaskSlip): Promise<string>;
  dispatchNamedCodeBot(slip: TaskSlip): Promise<void>;
  gate(slip: TaskSlip, signal: AbortSignal): Promise<Gate>;
  submitManagedReview(slip: TaskSlip, result: Passed): Promise<void>;
}

// BB statically checks each execution tuple. Briefings and user input stay in args.
const helper = String.raw`
const roleAgent = (role, prompt, opts = {}) => {
  const r = args.roles[role];
  if (!r) throw new Error("No settings were supplied for " + role + ".");
  const message = [r.brief, "The user's exact words: " + args.userWords, prompt,
    "Work only inside the folder you were given. Draft or research only. Never write code, spend money, publish, push, merge, send outside BB, delete work, take over the screen, change Mac permissions, log in or install live. If the job needs one of those, say so in your answer and stop."].join("\n\n");
  const label = role + ": " + (opts.label || "work");
  // SELECTIONS
  throw Error("Unknown role slot.");
};
const VERDICT = { type: "object", additionalProperties: false, required: ["pass", "findings"], properties: { pass: { type: "boolean" }, findings: { type: "array", maxItems: 20, items: { type: "string", maxLength: 600 } } } };
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
async function improve(writer, checker, first, ask, phases) {
  let draft = first, last = null;
  for (let round = 1; round <= Math.min(args.maxRounds || 3, 5); round += 1) {
    const v = await roleAgent(checker, "Check this against each item. Pass only when every item is met, and quote the evidence.\n" + ask + "\n\nWork to check:\n" + draft, { phase: phases.check, label: "check " + round, schema: VERDICT });
    if (v.pass && !v.findings.length) return { status: "passed", rounds: round, result: draft, findings: [] };
    if (last && same(last, v.findings)) return { status: "stopped", reason: "same findings twice", rounds: round, result: draft, findings: v.findings };
    last = v.findings;
    if (round < Math.min(args.maxRounds || 3, 5)) draft = await roleAgent(writer, "Fix only these findings and return the whole updated result.\n- " + v.findings.join("\n- ") + "\n\nCurrent result:\n" + draft, { phase: phases.write, label: "fix " + round });
  }
  return { status: "stopped", reason: "round limit", rounds: Math.min(args.maxRounds || 3, 5), result: draft, findings: last };
}
`;

export function assembleRecipe(recipeDir: string, recipe: Recipe, choices: Record<string, Execution> = {}) {
  if (!Object.hasOwn(slots, recipe)) throw Error("Unknown recipe.");
  const source = readFileSync(join(recipeDir, recipe + ".js"), "utf8");
  const marker = "//@include _role-agent.js";
  if (!source.startsWith("export const meta = {") || source.split(marker).length !== 2)
    throw Error("Invalid recipe template.");
  const calls = slots[recipe].map(slot => {
    const e = choices[slot];
    // BB runs a worker with no selection on the starting chat's provider, model and reasoning.
    if (!e) return `if (r.slot === ${JSON.stringify(slot)}) return agent(message, { label: label, phase: opts.phase, schema: opts.schema });`;
    if (!e.providerId?.trim() || !e.model?.trim()) throw Error("Select a provider and model.");
    const literal = JSON.stringify;
    const tuple = `provider: ${literal(e.providerId)}, model: ${literal(e.model)}, reasoningLevel: ${literal(e.reasoningLevel ?? "high")}`;
    return `if (r.slot === ${literal(slot)}) return agent(message, { ${tuple}, label: label, phase: opts.phase, schema: opts.schema });`;
  });
  return source.replace(marker, () => helper.replace("// SELECTIONS", () => calls.join("\n  ")));
}

// Every event increments version. Only a counted turn also increments turns.
// A block, resume (which resets turns), or new attempt invalidates the old result,
// even if the slip has reached the same state again.
export function sameAttempt(before: TaskSlip, current: TaskSlip) {
  return current.id === before.id && current.state === before.state && current.version - before.version === current.turns - before.turns;
}

export function createWorkflowLoops(deps: LoopDeps) {
  async function start(job: Code | NonCode) {
    if (job.kind === "code") {
      const slip = deps.slips.open(job);
      if (slip.state !== "open") return slip;
      const worker = await deps.reserveNamedCodeBot(slip);
      const bound = deps.slips.start(slip, worker);
      if (bound.state === "working") {
        try { await deps.dispatchNamedCodeBot(bound); }
        catch {
          const current = deps.slips.get(bound.id);
          if (sameAttempt(bound, current)) deps.slips.blockForWorker(worker, "Check worker dispatch.");
          return deps.slips.get(bound.id);
        }
      }
      return bound;
    }
    if (job.kind !== "research" && job.kind !== "draft") throw Error("Unsupported job.");
    if (!Object.hasOwn(slots, job.recipe)) throw Error("Unknown recipe.");
    const choices: Record<string, Execution> = {};
    if (!job.outcome.trim() || !job.userWords.trim() || !job.checks.length || job.checks.some(c => !c.trim()))
      throw Error("Supply the request, outcome and finish checks.");
    if (job.recipe === "fanout-synthesize" && (!job.parts?.length || job.parts.some(p => !p.trim())))
      throw Error("Supply research parts.");
    const maxRounds = Math.min(5, job.maxRounds ?? 3);
    if (!Number.isInteger(maxRounds) || maxRounds < 1) throw Error("Invalid round count.");
    const roles: Record<string, object> = Object.create(null);
    const names: Record<string, string> = {};
    let automatic: Execution | null | undefined;
    for (const slot of slots[job.recipe]) {
      const name = job.picks[slot]?.trim();
      if (!name) throw Error("Missing role for " + slot);
      const role = await deps.requireRole(name);
      if (Object.hasOwn(roles, role.name)) throw Error("Choose separate bots for each role.");
      names[slot] = role.name;
      let choice: Execution | null | undefined = job.execution?.[slot] ?? role.execution;
      if (!choice) choice = automatic === undefined ? automatic = await deps.automaticExecution() : automatic;
      if (choice) choices[slot] = choice;
      const { text } = await deps.roleBriefing(role);
      if (!text.trim()) throw Error("Missing bot briefing.");
      roles[role.name] = { brief: text, slot };
    }
    const script = assembleRecipe(deps.recipeDir, job.recipe, choices);
    if (await deps.validate(script) !== true) throw Error("Workflow validation failed.");
    return deps.run(script, { ...names, roles, maxRounds, userWords: job.userWords, outcome: job.outcome,
      checks: job.checks, ...(job.parts ? { parts: job.parts } : {}) });
  }

  /** `resubmit` moves a slip whose review ended without a verdict straight into the gate. */
  async function completeCode(ref: SlipRef, resubmit?: () => Promise<TaskSlip>) {
    const { slips } = deps;
    if (slips.get(ref.id).kind !== "code") throw Error("Expected a code slip.");
    const gating = resubmit ? await resubmit() : slips.complete(ref);
    if (gating.state !== "gating") return { slip: gating };
    // Reopening a review can yield while the owner cancels or replaces this attempt.
    const active = slips.get(gating.id);
    if (!sameAttempt(gating, active)) return { slip: active };
    let gate: Gate | undefined;
    try { gate = await deps.gate(gating, slips.gateSignal(gating.id)); }
    catch { gate = undefined; }
    const current = slips.get(gating.id);
    if (!sameAttempt(gating, current)) return { slip: current };
    if (gate?.status === "interrupted") return { slip: slips.gateInterrupted(current), gate };
    if (!gate || gate.status !== "passed")
      return { slip: slips.gateResult(current, gate?.failureDigest ?? "gate unavailable"), gate };
    const slip = slips.gateResult(current, null);
    if (slip.state === "reviewing") {
      try { await deps.submitManagedReview(slip, gate); }
      catch (error) {
        // A lost reply is ambiguous. Never retry a submission automatically.
        const current = slips.get(slip.id);
        const reason = error instanceof Error ? error.message.split("\n")[0].trim() : "";
        if (sameAttempt(slip, current)) slips.blockForWorker(slip.workerThread!,
          reason && !sensitive(reason) ? "Review submission: " + reason.slice(0, 300).trimEnd() : "Review submission unconfirmed.");
        return { slip: slips.get(slip.id), gate };
      }
    }
    return { slip: slips.get(slip.id), gate };
  }
  return { start, completeCode };
}
