export const meta = { name: "liquid-fanout-synthesize", description: "Split a question between bots, check each answer, then combine them", phases: [{ title: "Research" }, { title: "Check" }, { title: "Combine" }] };
//@include _role-agent.js
const parts = args.parts.slice(0, 6);
if (parts.length < args.parts.length) log("Skipped " + (args.parts.length - parts.length) + " parts over the limit of 6");
const answers = await pipeline(parts,
  (part) => roleAgent(args.worker, "Answer only this part, with a source for each claim.\n" + part, { phase: "Research", label: part.slice(0, 40) }),
  async (answer, part) => ({ part, answer, check: await roleAgent(args.checker, "Try to disprove this answer. Pass only if the sources support it.\nPart: " + part + "\n\n" + answer, { phase: "Check", label: part.slice(0, 40), schema: VERDICT }) }));
const good = answers.filter((a) => a && a.check.pass && !a.check.findings.length), weak = answers.filter((a) => a && (!a.check.pass || a.check.findings.length));
const missing = parts.filter((_, i) => !answers[i]).concat(args.parts.slice(6));
if (!good.length) return { status: "stopped", reason: "nothing passed its check", weak, missing };
const result = await roleAgent(args.writer, "Combine these checked answers. Name every gap and never fill one with a guess.\n" + JSON.stringify({ outcome: args.outcome, checks: args.checks, good, weak: weak.map((w) => ({ part: w.part, why: w.check.findings })), missing }), { phase: "Combine", label: "combine" });
return { status: weak.length || missing.length ? "partial" : "passed", result, weak: weak.map((w) => w.part), missing };
