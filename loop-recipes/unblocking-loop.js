export const meta = {
  name: "unblocking-loop",
  description: "Identify a real blocker and recommend the smallest authorized next step or wait",
  phases: [{ title: "Detect" }, { title: "Diagnose" }, { title: "Resolve" }],
};
//@include _role-agent.js
const assessment = {
  type: "object", additionalProperties: false, required: ["blocked", "evidence"],
  properties: { blocked: { type: "boolean" }, evidence: { type: "string", minLength: 1 } },
};
const detection = await roleAgent(args.detector,
  "Inspect only the supplied task evidence for a concrete obstacle to the next output. Mark blocked false for progress, holds, stops, valid waits or missing evidence. Silence alone proves nothing.",
  { phase: "Detect", schema: assessment });
if (!detection.blocked) return { status: "wait", detection };
const diagnosis = await roleAgent(args.diagnostician,
  "Check the cause against the latest direction, attempts and dependencies. Challenge repeated failed assumptions. Mark blocked false if already handled, uncertain or genuinely waiting. Explain the evidence.\n" + detection.evidence,
  { phase: "Diagnose", schema: assessment });
if (!diagnosis.blocked) return { status: "wait", detection, diagnosis };
const decision = await roleAgent(args.resolver,
  "Recommend the smallest authorized reversible next step for the current lead. Otherwise wait and name the missing input. Never act on the task, escalate, seek wider access, duplicate requests, poll or take over.\n" + diagnosis.evidence,
  { phase: "Resolve", schema: {
    type: "object", additionalProperties: false, required: ["status", "reason"],
    properties: { status: { type: "string", enum: ["recommend", "wait"] }, reason: { type: "string", minLength: 1 } },
  } });
return { detection, diagnosis, status: decision.status, reason: decision.reason };
