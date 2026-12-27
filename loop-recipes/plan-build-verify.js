export const meta = { name: "liquid-plan-build-verify", description: "Plan the work, do it, then check it against the finish line", phases: [{ title: "Plan" }, { title: "Build" }, { title: "Verify" }] };
//@include _role-agent.js
const ask = "- " + args.checks.join("\n- ");
const plan = await roleAgent(args.planner, "Write a short plan for this. List steps, risks and what would prove each item.\n" + args.outcome + "\n\nIt is finished when:\n" + ask, { phase: "Plan", label: "plan" });
const built = await roleAgent(args.builder, "Carry out this plan and return the result with proof.\n" + plan + "\n\nIt is finished when:\n" + ask, { phase: "Build", label: "build" });
return { plan, ...(await improve(args.builder, args.verifier, built, ask, { write: "Build", check: "Verify" })) };
