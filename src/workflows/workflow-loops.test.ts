import { expect, test, vi } from "vitest";
import { registerTeamCli } from "../team/team-cli";
import { assembleRecipe, createWorkflowLoops, type LoopDeps } from "./workflow-loops";

const base = { kind: "draft" as const, userWords: "Original request", outcome: "Short answer", checks: ["Cite evidence"] };
const execution = { ...base, checks: [...base.checks], recipe: "execution-loop" as const,
  picks: { planner: "A", executor: "B", verifier: "C" } };
function harness(...responses: unknown[]) {
  const agent = vi.fn((_message: string, _opts: {phase: string}) => responses.shift());
  const validate = vi.fn(async (_script: string) => true);
  const run = vi.fn(async (script: string, args: object) => {
    expect(script).toBe(validate.mock.calls.at(-1)?.[0]);
    expect(script).not.toContain(base.userWords);
    const body = script.replace(/^export const meta/, "const meta");
    return new Function("agent", "args", "return (async () => {\n" + body + "\n})()")(agent, args);
  });
  const loops = createWorkflowLoops({
    recipeDir: "loop-recipes", validate, run,
    requireRole: async (name: string) => ({ name, description: name }),
    automaticExecution: async () => null,
    roleBriefing: async ({name}: {name:string}) => ({text: "Brief " + name}),
  } as unknown as LoopDeps);
  return { ...loops, agent, run, validate };
}

test("execution repairs and rechecks the whole answer before delivery", async () => {
  const h = harness("plan", "first", {pass:false, findings:["missing"]}, "fixed", {pass:true, findings:[]});
  expect(await h.start(execution)).toMatchObject({status:"passed", result:"fixed", rounds:2});
  expect(h.agent.mock.calls.map(c => c[1].phase)).toEqual(["Plan","Do","Verify","Do","Verify"]);
  for (const [message] of h.agent.mock.calls)
    for (const part of [base.userWords, base.outcome, base.checks[0], "read-only"]) expect(message).toContain(part);
  expect(h.agent.mock.calls[3][0]).toContain("missing");
  expect(h.agent.mock.calls[4][0]).toContain("fixed");
});

test("repeated findings and the round cap stop repairs", async () => {
  const fail = (key: string) => ({pass:false, findings:[key]});
  const repeat = harness("plan", "answer", fail("gap"), "repair", fail("gap"));
  expect(await repeat.start(execution)).toMatchObject({status:"stopped", reason:"repeated findings", rounds:2});
  const cap = harness("plan", ...[1,2,3,4,5].flatMap(i => ["answer", fail(String(i))]));
  expect(await cap.start({...execution, maxRounds:9})).toMatchObject({status:"stopped", reason:"round limit", rounds:5});
  expect(cap.agent).toHaveBeenCalledTimes(11);
});

test("retrospective returns a single structured proposal or none", async () => {
  for (const trial of [null, {trigger:"handoff", change:"attach summary", success:"fewer questions", revert:"remove if slower"}]) {
    const h = harness("evaluation", "lesson", {reason:"evidence", trial});
    const report = await h.start({...base, recipe:"self-improvement-loop", picks:{evaluator:"A", analyst:"B", proposer:"C"}});
    expect(report).toEqual({evaluation:"evaluation", lesson:"lesson", reason:"evidence", trial});
    expect(h.agent.mock.calls[2][1]).toMatchObject({schema:{properties:{trial:{
      type:"object", nullable:true, required:["trigger","change","success","revert"],
    }}}});
  }
});

test("unblocking stops at a valid wait or suggests one next step", async () => {
  const job = {...base, kind:"research" as const, recipe:"unblocking-loop" as const,
    picks:{detector:"A", diagnostician:"B", resolver:"C"}};
  const blocked = {blocked:true, evidence:"missing input"};
  const wait = {blocked:false, evidence:"in progress"};
  for (const responses of [[wait], [blocked, wait], [blocked, blocked, {status:"recommend", reason:"use supplied copy"}]]) {
    const h = harness(...responses);
    expect(await h.start(job)).toMatchObject({status:responses.length === 3 ? "recommend" : "wait"});
    expect(h.agent).toHaveBeenCalledTimes(responses.length);
  }
});

test("fail closed on invalid roles, checks, rounds, selections and failed BB validation", async () => {
  const h = harness();
  for (const patch of [{picks:{}}, {picks:{...execution.picks, verifier:"B"}}, {checks:[]},
    {picks:{...execution.picks, extra:"D"}}, {execution:{extra:{providerId:"p",model:"m"}}},
    {execution:{planner:{providerId:"p"}}}, {maxRounds:0}]) {
    await expect(h.start({...execution, ...patch} as typeof execution)).rejects.toThrow();
  }
  expect(h.validate).not.toHaveBeenCalled();
  h.validate.mockResolvedValue(false);
  await expect(h.start(execution)).rejects.toThrow("validation failed");
  expect(h.run).not.toHaveBeenCalled();
});

function cli(startWorkflowLoop: unknown) {
  type Command = {run(args:string[], ctx:object):Promise<{exitCode:number; stdout:string; stderr?:string}>};
  let cmd!: Command;
  registerTeamCli({
    background:{schedule:vi.fn()}, cli:{register:(c:Command) => {cmd=c;}},
  } as never, {installSlot:{}, startWorkflowLoop} as never);
  return (...args:string[]) => cmd.run(["loop","start",...args], {threadId:"origin", projectId:"project"});
}
const common = ["--user-words",base.userWords,"--outcome",base.outcome,"--checks-json",JSON.stringify(base.checks)];
const roles = ["--role","planner=A","--role","executor=B","--role","verifier=C"];

test("SDK CLI runs the validated recipe and returns the preview", async () => {
  const h = harness();
  h.run.mockResolvedValue({previewDirective:"preview"});
  const call = cli(h.start);
  const response = await call("execution-loop","--kind","research",...common,...roles,"--execution","planner=p:m:low");
  expect(response.stdout).toContain("preview");
  expect(h.run.mock.calls[0][0]).toContain('provider: "p", model: "m", reasoningLevel: "low"');
  expect(h.run.mock.calls[0][1]).toMatchObject(execution.picks);
});

test("retired recipes, stale options and malformed selections never dispatch", async () => {
  const start = vi.fn();
  const call = cli(start);
  for (const name of ["writer-reviewer","plan-build-verify","fanout-synthesize","constructor"]) {
    expect(() => assembleRecipe("loop-recipes",name as never)).toThrow("Unknown recipe");
    expect((await call(name,"--kind","draft",...common,...roles)).exitCode).not.toBe(0);
  }
  for (const extra of [["--parts-json","[]"], ["--role","planner=D"], ["--execution","executor=p:m:low:extra"]]) {
    expect((await call("execution-loop","--kind","draft",...common,...roles,...extra)).exitCode).not.toBe(0);
  }
  expect(start).not.toHaveBeenCalled();
});

test("code uses named managed dispatch and rejects a recipe", async () => {
  const start = vi.fn(async () => ({id:"slip",role:"Builder",state:"working"}));
  const call = cli(start);
  const args = ["--kind","code","--role","Builder",...common,"--request","job",
    "--verify-provider","p","--verify-bot","B","--verify-host","host","--verify-plugin","plugin","--verify-install","/example"];
  expect((await call("execution-loop",...args)).exitCode).not.toBe(0);
  const response = await call(...args);
  expect(response.exitCode, response.stderr).toBe(0);
  expect(start).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledWith(expect.objectContaining({kind:"code",role:"Builder"}),
    expect.objectContaining({code:expect.objectContaining({verificationTarget:expect.objectContaining({bot:"B"})})}));
});

test("CLI help lists the required slots and excludes retired options", async () => {
  const help = await cli(vi.fn())("--help");
  expect(help.exitCode).toBe(0);
  for (const term of ["execution-loop", "verifier", "self-improvement-loop", "proposer", "unblocking-loop", "diagnostician"])
    expect(help.stdout).toContain(term);
  expect(help.stdout).not.toMatch(/parts-json|writer-reviewer|fanout-synthesize|plan-build-verify/);
});

test("one-pass recipes reject repair counts and missing roles before dispatch", async () => {
  const h = harness();
  const call = cli(h.start);
  for (const flags of [[], ["--role","resolver=C","--max-rounds","2"]]) {
    const response = await call("unblocking-loop","--kind","research",...common,
      "--role","detector=A","--role","diagnostician=B",...flags);
    expect(response.exitCode).not.toBe(0);
  }
  expect(h.run).not.toHaveBeenCalled();
});
