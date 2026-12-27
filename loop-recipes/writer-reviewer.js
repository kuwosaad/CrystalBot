export const meta = { name: "liquid-writer-reviewer", description: "One bot writes, a different bot checks, until it passes or stops", phases: [{ title: "Write" }, { title: "Review" }] };
//@include _role-agent.js
const ask = "- " + args.checks.join("\n- ");
const first = await roleAgent(args.writer, args.outcome + "\n\nIt is finished when:\n" + ask, { phase: "Write", label: "draft" });
return improve(args.writer, args.reviewer, first, ask, { write: "Write", check: "Review" });
