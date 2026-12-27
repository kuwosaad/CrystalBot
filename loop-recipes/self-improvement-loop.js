export const meta = {
  name: "self-improvement-loop",
  description: "Learn from completed work and propose at most one reversible trial",
  phases: [{ title: "Evaluate" }, { title: "Learn" }, { title: "Propose" }],
};
//@include _role-agent.js
const evaluation = await roleAgent(args.evaluator,
  "Evaluate only the specified completed work. Compare the original goal, evidence and actual outcome. Note successes, misses and unknowns. Exclude ongoing work and distinguish required waits from avoidable delays.",
  { phase: "Evaluate" });
const lesson = await roleAgent(args.analyst,
  "Identify the strongest supported lesson, its cause and where it applies. Consider counterexamples and any existing trial. Say when evidence is insufficient.\n" + evaluation,
  { phase: "Learn" });
const field = { type: "string", minLength: 1 };
const proposal = await roleAgent(args.proposer,
  "Propose one small reversible trial within this scope only if justified. Give a trigger, change, observable success measure and when and how to revert. Return null for trial if an existing trial is open or evidence is weak. Explain why. Never apply or schedule it.\n" + evaluation + "\nLesson:\n" + lesson,
  { phase: "Propose", schema: {
    type: "object", additionalProperties: false, required: ["reason", "trial"],
    properties: {
      reason: field,
      trial: {
        type: "object", nullable: true, additionalProperties: false,
        required: ["trigger", "change", "success", "revert"],
        properties: { trigger: field, change: field, success: field, revert: field },
      },
    },
  } });
return { evaluation, lesson, reason: proposal.reason, trial: proposal.trial };
