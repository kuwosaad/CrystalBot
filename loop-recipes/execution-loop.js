export const meta = {
  name: "execution-loop",
  description: "Plan, produce and independently verify a draft or research answer",
  phases: [{ title: "Plan" }, { title: "Do" }, { title: "Verify" }],
};
//@include _role-agent.js
const plan = await roleAgent(args.planner,
  "Plan backwards from the usable result. Identify dependencies and evidence for each check.", { phase: "Plan" });
let result = await roleAgent(args.executor,
  "Produce the complete answer with evidence and flag gaps. Plan:\n" + plan, { phase: "Do" });
const verdict = {
  type: "object", additionalProperties: false, required: ["pass", "findings"],
  properties: {
    pass: { type: "boolean" },
    findings: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 600 } },
  },
};
let previous;
for (let round = 1; round <= args.maxRounds; round++) {
  const check = await roleAgent(args.verifier,
    "Independently verify the entire answer against the request and every check. Pass only with evidence for all checks and no findings. List specific gaps on failure.\n" + result,
    { phase: "Verify", label: "check " + round, schema: verdict });
  const findings = check.findings;
  const delivery = { plan, result, rounds: round, findings };
  if (result.trim() && check.pass && !findings.length) return { status: "passed", ...delivery };
  const signature = JSON.stringify([...findings].sort());
  if (!findings.length || previous === signature || round === args.maxRounds) {
    const reason = !findings.length ? "no actionable findings" : previous === signature ? "repeated findings" : "round limit";
    return { status: "stopped", reason, ...delivery };
  }
  previous = signature;
  result = await roleAgent(args.executor,
    "Repair only these gaps and return the complete revised answer with evidence.\n- " + findings.join("\n- ") + "\nCurrent answer:\n" + result,
    { phase: "Do", label: "repair " + round });
}
