import { decode, visual, type Picture } from "../reflexes/picture";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { lstat, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { delimiter, basename, isAbsolute, join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { TaskSlip } from "./task-slips-contract";

export interface GateInput {
  picture?: Picture;
  signal?: AbortSignal;
  cwd: string; storage: string; hostId: string; mainHostId: string | null;
  base: string; summary?: string;
  /** Run the checks even if this diff already passed. */
  fresh?: boolean;
  /** Leave out to read the changed files from Git. */
  files?: string[];
  slip: Pick<TaskSlip, "userWords" | "outcome" | "checks">;
}
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const limit = 8 * 1024 * 1024;
// The full suite alone can pass 5 minutes on a busy Mac.
const gateLimit = 10 * 60000;
// Leave room for three full gates ahead of us, but bound a stuck listener or missing resume.
const queueLimit = 3 * gateLimit;
const cache = new Map<string, string>();
const forbidden = /^(?:\.env.*|.*\.(?:pem|key|sqlite)|id_.*|bb\.db)$/i;
const config = /^(?:package(?:-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|.*config(?:\..*)?|\.[^.]+rc(?:\..*)?)$/i;
const known = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|(?<![A-Za-z0-9])(?:AKIA|ASIA|AIDA|AROA|AIPA|ANPA|ANVA|ASCA)[A-Z0-9]{16}/;
function highEntropy(value: string) {
  const counts = new Map<string, number>();
  for (const c of value) counts.set(c, (counts.get(c) ?? 0) + 1);
  let entropy = 0;
  for (const n of counts.values()) {
    const p = n / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy >= 3.5;
}

export function sensitive(line: string) {
  if (known.test(line)) return true;
  // Escapes and URL encoding can put a word character immediately before a key.
  // Judge the suffix so ordinary names like task-slips-contract still pass.
  for (const [, value] of line.matchAll(/(?:sk-|ghp_|xox[bp]-)([\w-]{20,})/g)) {
    const mixedCase = /[a-z]/.test(value) && /[A-Z]/.test(value);
    const alphanumeric = /[a-z]/i.test(value) && /\d/.test(value);
    if (mixedCase || alphanumeric || (!/[-_]/.test(value) && highEntropy(value))) return true;
  }
  for (const match of line.matchAll(/(?:key|token|secret)["']?\s*[:=]\s*(["'`]?)([^\s"',;`]{16,})/gi)) {
    const [, quote, value] = match;
    // Unquoted function calls such as JSON.stringify(...) are expressions.
    if (!quote && /^[a-z_$][\w$]*(?:\.[a-z_$][\w$]*)*\(/i.test(value)) continue;
    if (highEntropy(value)) return true;
  }
  return false;
}
export function secretLocations(file: string, patch: string) {
  let line = 0;
  const hits: { file: string; line: number }[] = [];
  for (const row of patch.split("\n")) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (header) line = Number(header[1]);
    else if (line && row.startsWith("+")) {
      if (sensitive(row.slice(1))) hits.push({ file, line });
      line++;
    } else if (row.startsWith(" ")) line++;
  }
  return hits;
}
class Refusal extends Error {
  readonly fingerprint: string;
  constructor(message: string, fingerprint = message) { super(message); this.fingerprint = fingerprint; }
}
class CommandFailure extends Error {
  readonly digest: string;
  constructor(digest: string, readonly diagnostics: string) { super("Command failed."); this.digest = digest; }
}
function failedCheck(message: string, error: unknown): never {
  if (error instanceof Refusal) throw error;
  throw new Refusal(message + (error instanceof CommandFailure && error.diagnostics ? "\n" + error.diagnostics : ""), error instanceof CommandFailure ? message + error.digest : message);
}
function refuse(message: string): never { throw new Refusal(message); }

/** Failing tests as file:line only. A failure whose line is unclear is left out rather than guessed. */
function failingTests(cwd: string, output: string[]) {
  const found = new Set<string>();
  let file: string | undefined;
  let lines = new Set<string>();
  function close() {
    if (file && lines.size === 1) found.add(`Failing test: ${file}:${[...lines][0]}`);
    file = undefined;
    lines = new Set();
  }
  for (const line of output) {
    if (/^\s*(?:FAIL\s|⎯)/.test(line)) {
      close();
      const name = /^\s*FAIL\s+([\w./-]+\.(?:test|spec)\.[cm]?[jt]sx?)(?:\s|$)/.exec(line)?.[1];
      if (name && !isAbsolute(name) && !name.includes("..") && existsSync(join(cwd, name))) file = name;
      continue;
    }
    const at = /^\s*❯ (?:.* )?([\w./-]+):(\d+):\d+\s*$/.exec(line);
    if (at && at[1] === file) lines.add(at[2]);
  }
  close();
  return [...found].slice(0, 10);
}

// Only forward recognized diagnostic markers; arbitrary output can contain secrets.
function command(cwd: string, signal: AbortSignal, bin: string, args: string[], ok = [0], env: NodeJS.ProcessEnv = {}, onLine?: (line: string) => void): Promise<Buffer> {
  signal.throwIfAborted();
  return new Promise((done, fail) => {
    const detached = process.platform !== "win32";
    const child = spawn(bin, args, { cwd, detached, env: { ...process.env, PATH: [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].filter(Boolean).join(delimiter), NODE_ENV: "test", CRYSTALBOT_TEST_NO_WAIT: undefined, ELECTRON_RUN_AS_NODE: undefined, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    if (onLine) createInterface({ input: child.stdout }).on("line", onLine);
    const errors: Buffer[] = [];
    let size = 0;
    const chunks: Buffer[] = [];
    function kill() {
      try {
        if (detached && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch { /* Already exited. */ }
    }
    signal.addEventListener("abort", kill, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) kill();
      else chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) kill();
      else errors.push(chunk);
    });
    child.on("error", fail);
    child.on("close", code => {
      signal.removeEventListener("abort", kill);
      if (signal.aborted || size > limit || code === null || !ok.includes(code)) {
        // Distinguish unrelated failures without leaking diagnostics or hashing volatile timings.
        const output = stripVTControlCharacters(Buffer.concat([...chunks, ...errors]).toString()).split("\n");
        const lines = output
          .filter(line => /error TS\d+|FAIL |Error:|AssertionError|× |npm (?:ERR!|error)/i.test(line));
        const fingerprint = lines
          .filter(line => /error TS\d+|FAIL |Error:|AssertionError|× /.test(line))
          .map(line => line.replace(/\d+(?:\.\d+)?m?s\b/g, "").trim()).sort();
        const diagnostics = [...failingTests(cwd, output), ...lines.slice(-30)
          .map(line => {
            const ts = /\((\d+),(\d+)\): error (TS\d+)/.exec(line);
            const npm = /npm (?:ERR!|error) (?:code )?(ENOENT|EACCES|EEXIST|EPERM|ELIFECYCLE|ENOSPC|ENOMEM|ETIMEDOUT|EADDRINUSE|ECONNRESET|ERESOLVE)\b/.exec(line);
            const file = /(?:^|FAIL +)([\w./-]+\.[cm]?[jt]sx?)(?:\(| |$)/.exec(line)?.[1];
            const label = file && !isAbsolute(file) && !file.includes("..") && existsSync(join(cwd, file)) ? file + " " : "";
            if (ts) return `${label}TypeScript ${ts[3]} at line ${ts[1]}, column ${ts[2]} [details redacted]`;
            if (npm) return `npm failure ${npm[1].toUpperCase()} [details redacted]`;
            if (/npm (?:ERR!|error)/i.test(line)) return "npm failure [details redacted]";
            if (/FAIL /.test(line)) return label + "Test file failed [details redacted]";
            return "Error: [details redacted]";
          })].join("\n");
        fail(new CommandFailure(hash(fingerprint.join("\n")), diagnostics));
      }
      else done(Buffer.concat(chunks));
    });
  });
}

type Artifact = { path: string; sha256: string };
/** The diff from base to the worktree, or to one commit when `head` is given. */
async function snapshot({ cwd, files }: { cwd: string; files?: string[] }, base: string, signal: AbortSignal, head?: string) {
  const range = head ? [base, head] : [base];
  const git = (args: string[], ok?: number[]) => command(cwd, signal, "git", args, ok);
  const names = (buf: Buffer) => buf.toString().split("\0").filter(Boolean);
  const tracked = names(await git(["diff", "--no-renames", "--name-only", "-z", ...range, "--"]));
  const extra = head ? [] : names(await git(["ls-files", "-z", "--others", "--exclude-standard"]));
  if (extra.some(file => tracked.includes(file))) refuse("Resolve staged deletions with replacement files.");
  const changed = [...tracked, ...extra].sort();
  if (!changed.length) refuse("Empty diff.");
  if (files && (changed.length !== files.length || [...files].sort().some((name, i) => name !== changed[i])))
    refuse("Declared files do not match the diff.");
  const artifacts: Artifact[] = [];
  const chunks: Buffer[] = [];
  let size = 0;
  const options = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames",
    "--src-prefix=a/", "--dst-prefix=b/", "--full-index", "--unified=3"];
  for (const file of changed) {
    if (file.split("/").some(part => forbidden.test(part) || part === "..") || /[\x00-\x1f\ufffd]/.test(file))
      refuse("Restricted file in diff.");
    const path = resolve(cwd, file);
    const stat = await lstat(path).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (stat) {
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024 || await realpath(path) !== path)
        refuse("Expected a regular file of at most 2 MiB.");
      const bytes = await readFile(path, { signal });
      if (bytes.includes(0)) refuse("Binary file in diff.");
      artifacts.push({ path, sha256: hash(bytes) });
    }
    const patch = tracked.includes(file)
      ? await git(["--literal-pathspecs", ...options, ...range, "--", file])
      : await git([...options, "--no-index", "--", "/dev/null", file], [1]);
    if ((size += patch.length) > limit) refuse("Patch exceeds the review limit.");
    const text = patch.toString();
    if (!patch.length || /^Binary files /m.test(text) || text.includes("\ufffd"))
      refuse("Cannot review opaque changes.");
    const hit = secretLocations(file, text)[0];
    if (hit) refuse("Possible secret at " + hit.file + ":" + hit.line);
    chunks.push(patch);
  }
  const patch = Buffer.concat(chunks);
  if (!patch.length) refuse("Empty diff.");
  return { patch, artifacts, revision: hash(patch), changed };
}

/** The tree this branch started from, like `git diff base...HEAD`, so later work on the base is not in the diff. */
async function reviewBase(cwd: string, base: string, head: string | undefined, signal: AbortSignal) {
  const git = async (...args: string[]) => (await command(cwd, signal, "git", args)).toString().trim();
  const parse = (ref: string) => git("rev-parse", "--verify", "--end-of-options", ref);
  // A tree hash is also a valid base, but only commits have a fork point.
  if (await git("cat-file", "-t", await parse(base)) === "tree") return parse(base);
  const fork = await git("merge-base", await parse(base + "^{commit}"), head ?? "HEAD");
  return parse(fork + "^{tree}");
}

/**
 * Whether the files on disk are exactly this commit. A fresh index has no assume-unchanged or skip-worktree
 * flags and no cached file times, so Git has to read every tracked file.
 */
async function holdsCommit(cwd: string, storage: string, head: string, signal: AbortSignal) {
  await mkdir(storage, { recursive: true, mode: 0o700 });
  // The fresh index cannot see staged changes when the files on disk match HEAD.
  if ((await command(cwd, signal, "git", ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"])).length)
    return false;
  const index = join(storage, randomUUID() + ".index");
  const git = (...args: string[]) => command(cwd, signal, "git",
    ["-c", "core.fsmonitor=false", "-c", "core.sparseCheckout=false", ...args], [0], { GIT_INDEX_FILE: index });
  try {
    await git("read-tree", head);
    return !(await git("status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none")).length;
  } finally { await rm(index, { force: true }); }
}

async function packageScripts(cwd: string, signal: AbortSignal): Promise<Record<string, unknown>> {
  try {
    const raw = JSON.parse(await readFile(join(cwd, "package.json"), { encoding: "utf8", signal })) as { scripts?: unknown };
    return raw && typeof raw === "object" && raw.scripts && typeof raw.scripts === "object"
      ? raw.scripts as Record<string, unknown>
      : {};
  } catch {
    signal.throwIfAborted();
    return {};
  }
}

function hasScript(scripts: Record<string, unknown>, name: string) {
  const value = scripts[name];
  return typeof value === "string" && value.trim().length > 0;
}

// Vitest's own dependency graph, including transitive importers.
const countRelated = `
import { createVitest } from "vitest/node";
const ctx = await createVitest("test", { watch: false, related: process.argv.slice(1) });
try { console.log("related=" + JSON.stringify((await ctx.getRelevantTestSpecifications()).map(spec => spec.moduleId))); }
finally { await ctx.close(); }`;
type Turn = "waiting" | "running" | "legacy";
async function checks(input: GateInput, files: string[], signal: AbortSignal, onTurn: (turn: Turn) => void) {
  // Only discount time when nothing is executing. A hung parallel typecheck must still expire.
  let typesDone = false;
  let turn: Turn = "running";
  const node = (...args: string[]) => command(input.cwd, signal, "node", args);
  const scripts = await packageScripts(input.cwd, signal);
  const hasRootTsc = existsSync(join(input.cwd, "node_modules/typescript/bin/tsc"));
  const hasRootVitest = existsSync(join(input.cwd, "node_modules/vitest/package.json"));
  async function typecheck() {
    if (hasRootTsc) {
      await node("node_modules/typescript/bin/tsc", "--noEmit", "--incremental", "--tsBuildInfoFile",
        join(input.storage, "gate.tsbuildinfo"));
      return "tsc --noEmit --incremental passed";
    }
    if (!hasScript(scripts, "check"))
      refuse("Type check cannot run: TypeScript is not installed at the repo root and package.json has no check script.");
    await command(input.cwd, signal, "npm", ["run", "check"]);
    return "npm run check passed";
  }
  async function tests() {
    let full = !hasRootVitest || files.some(file => config.test(basename(file))) || files.length > 40;
    const paths = files.map(file => "./" + file);
    if (!full) {
      const report = await node("--input-type=module", "-e", countRelated, "--", ...paths);
      const related = JSON.parse(/^related=(.*)$/m.exec(report.toString())?.[1] ?? "[]") as string[];
      full = related.length > 40 || related.length === 0;
      if (!full) {
        if (existsSync(join(input.cwd, "package.json"))) await command(input.cwd, signal, "npm", ["test", "--", ...related, "--maxWorkers=2"]);
        else await node("node_modules/vitest/vitest.mjs", "related", "--run", ...paths);
        return "vitest related --run passed";
      }
    }
    if (!hasScript(scripts, "test"))
      refuse("Test check cannot run: package.json has no test script.");
    // Only paired, invocation-specific markers can extend the deadline.
    const turnId = randomUUID();
    await command(input.cwd, signal, "npm", ["test"], [0], { CRYSTALBOT_GATE_TURN: turnId }, line => {
      if (line === turnId + ":waiting") turn = "waiting";
      else if (line === turnId + ":running") turn = "running";
      else if (turn === "running" && line === "Waiting for another full test suite on this machine to finish.") turn = "legacy";
      else return;
      if (typesDone) onTurn(turn);
    }).finally(() => { turn = "running"; onTurn(turn); });
    return "npm test passed (full suite)";
  }
  const results = await Promise.all([
    typecheck().then(result => {
      typesDone = true;
      onTurn(turn);
      return result;
    }, error => failedCheck("Type check failed. Run npm run check.", error)),
    tests().catch(error => failedCheck("Test check failed. Run npm test.", error)),
  ]);
  return results.join("\n");
}

async function artifact(path: string, data: Buffer | string) {
  if (path.length > 450) refuse("Artifact path is too long.");
  const sha256 = hash(data);
  try { await writeFile(path, data, { flag: "wx", mode: 0o600 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !(await lstat(path)).isFile() ||
        hash(await readFile(path)) !== sha256) throw error;
  }
  return { path, sha256 };
}

async function local(input: GateInput, signal: AbortSignal, onTurn: (turn: Turn) => void) {
  if (!isAbsolute(input.storage) || input.hostId.length > 256 || !input.base.trim()) refuse("Supply storage and base.");
  const summary = input.summary?.trim();
  if (summary && sensitive(summary)) refuse("Possible secret in summary.");
  const cwd = await realpath(input.cwd);
  input = { ...input, cwd };
  if ((await command(cwd, signal, "git", ["rev-parse", "--show-toplevel"])).toString().trim() !== cwd)
    refuse("Run the gate at the repository root.");
  // Without a declared list, review exactly base...HEAD for one pinned commit.
  const readHead = () => command(cwd, signal, "git", ["rev-parse", "--verify", "HEAD^{commit}"]).then(out => out.toString().trim(), () => undefined);
  const head = input.files ? undefined : await readHead();
  if (!input.files && !(head && await holdsCommit(cwd, input.storage, head, signal)))
    refuse("Uncommitted changes. Commit them, or list every changed file with --file.");
  const base = await reviewBase(cwd, input.base, head, signal);
  const before = await snapshot(input, base, signal, head);
  const { revision, changed, patch } = before;
  await mkdir(input.storage, { recursive: true, mode: 0o700 });
  const picture = input.picture;
  let evidence = "";
  let ledger;
  if (picture && visual(changed)) {
    const reason = picture.reason?.trim();
    if (!picture.path && reason && reason.length >= 16 && reason.length <= 500 && !sensitive(reason)) {
      evidence = "Reviewer: verify why no screenshot was possible: " + reason + "\n";
      await picture.record("exception");
    } else {
      try {
        const png = await decode(picture, signal);
        ledger = [await artifact(join(input.storage, hash(png) + ".png"), png)];
        evidence = "Reviewer: open the source ledger screenshot and check it shows this change.\n";
      } catch {
        await picture.record("blocked");
        refuse('Visual change needs a readable new screenshot (32px minimum, up to 8 MiB). Use --picture "$BB_THREAD_STORAGE/' + picture.job + '.png" or --no-picture-reason with a specific explanation (16–500 characters).');
      }
      await picture.record("accepted");
    }
  }
  const key = JSON.stringify([cwd, base, revision, before.artifacts, head]);
  const passed = input.fresh ? undefined : cache.get(key);
  const cached = passed !== undefined;
  const proof = passed ?? await checks(input, changed, signal, onTurn);
  const after = await snapshot(input, base, signal, head);
  // The checks ran on the worktree, so it must still hold the pinned commit.
  const moved = head && (head !== await readHead() || !await holdsCommit(cwd, input.storage, head, signal));
  if (moved || revision !== after.revision || JSON.stringify(before.artifacts) !== JSON.stringify(after.artifacts))
    refuse("Files changed during the gate.");
  const artifacts = [await artifact(join(input.storage, revision + ".patch"), patch)];
  signal.throwIfAborted();
  const { userWords, outcome, checks: finish } = input.slip;
  const requirements = [outcome, ...finish].join("\n");
  if (userWords.length > 12000 || requirements.length > 12000) refuse("Review requirements exceed the packet limit.");
  const packet = { userWords, requirements, hostId: input.hostId,
    source: cwd, base, revision, ...(ledger ? { ledger } : {}), proof: (evidence + (summary ? `${proof}\n\nWriter claim (unverified): ${summary}` : proof)).slice(0, 8000), artifacts };
  if (cache.size >= 128) cache.delete(cache.keys().next().value!);
  cache.set(key, proof);
  return { status: "passed" as const, packet, cached };
}

/** Rebuild the reviewed diff from the current workspace, including untracked files. */
export async function workspaceMatches(source: string, base: string, revision: string) {
  try {
    const cwd = await realpath(source);
    if (cwd !== source) return false;
    const signal = AbortSignal.timeout(30000);
    const root = (await command(cwd, signal, "git", ["rev-parse", "--show-toplevel"])).toString().trim();
    if (root !== cwd) return false;
    const result = await snapshot({ cwd }, base, signal);
    return result.revision === revision;
  } catch { return false; }
}

export async function runPreReviewGate(input: GateInput, timeoutMs = gateLimit, queueMs = queueLimit) {
  if (!input.mainHostId || input.mainHostId !== input.hostId) {
    const message = "Remote job. Run npm run check && npm test on the worker host and attach scrubbed diagnostics.";
    return { status: "remote" as const, message, failureDigest: hash(message) };
  }
  const controller = new AbortController();
  const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal;
  let contended = false;
  const abort = () => controller.abort();
  let remaining = Math.min(timeoutMs, gateLimit);
  const started = performance.now();
  let timer = setTimeout(abort, remaining);
  // Only a paired marker can pause and resume the execution clock. Older runners
  // announce contention but never admission. Keep their hard deadline and treat
  // an ambiguous timeout as interrupted, never a pass or a failed code check.
  let state: "active" | "queued" | "resumed" = "active";
  function onTurn(turn: Turn) {
    if (signal.aborted) return;
    contended = turn !== "running";
    if (turn === "waiting" && state === "active") {
      remaining -= performance.now() - started;
      if (remaining <= 0) return abort();
      clearTimeout(timer);
      timer = setTimeout(abort, Math.min(queueMs, queueLimit));
      state = "queued";
    } else if (turn === "running" && state === "queued") {
      clearTimeout(timer);
      timer = setTimeout(abort, remaining);
      state = "resumed";
    }
  }
  try {
    signal.throwIfAborted();
    const timeout = new Promise<never>((_, reject) => signal.addEventListener("abort",
      () => reject(Error("Timeout")), { once: true }));
    return await Promise.race([local(input, signal, onTurn), timeout]);
  } catch (error) {
    if (input.signal?.aborted) return { status: "interrupted" as const, message: "Gate cancelled." };
    if (signal.aborted && contended)
      return { status: "interrupted" as const, message: "Full suite was busy. Retry bb team complete. No failed check counted." };
    const message = controller.signal.aborted ? "Gate timed out." :
      error instanceof Refusal ? error.message : "Gate failed. Check repository, base, and tools.";
    return { status: "failed" as const, message, failureDigest: hash(error instanceof Refusal ? error.fingerprint : message) };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
