import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";
import { landingKey, landingPrefix, landingRecord, type Landing } from "./landing-contract";
import { sensitive, workspaceMatches } from "./pre-review-gate";
import { reportToParent, type ReviewPipeline } from "./review-pipeline";
import type { VerificationRegistry } from "./verification";
import type { createTaskSlips } from "./task-slips";
import type { teamInstallSlot } from "./install-slot";

// BB compiles the source and requires the result, so in the running plugin this is the
// exact file in memory, hashed as it loads. In tests and ES module builds there is none.
let artifact: { path: string; sha256: string } | null = null;
try {
  artifact = { path: module.filename, sha256: createHash("sha256").update(readFileSync(module.filename)).digest("hex") };
} catch { /* not loaded by BB */ }

const { BB_CLI_DIR, BB_CLI, PATH } = process.env;
const cliDir = BB_CLI_DIR || (BB_CLI && isAbsolute(BB_CLI) ? dirname(BB_CLI) : undefined);
const env = {
  ...process.env,
  ELECTRON_RUN_AS_NODE: undefined,
  PATH: [cliDir, PATH, "/opt/homebrew/bin", "/usr/local/bin"].filter(Boolean).join(delimiter),
};
class RebaseConflict extends Error {}

function missingTool(path: string) {
  const dirs = path.split(delimiter).filter(isAbsolute);
  return ["bb", "node", "npm", "git"].find(name => !dirs.some(dir => {
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch { return false; }
  }));
}
async function runCommand(env: NodeJS.ProcessEnv, cwd: string, bin: string, ...args: string[]) {
  const timeout = bin === "npm" && args[0] === "test" ? 12 * 60000 : 300000; // The full suite can pass 5 minutes on a busy Mac.
  const result = await promisify(execFile)(bin, args, { cwd, env, timeout, maxBuffer: 8 * 1024 * 1024 });
  return result.stdout.trim();
}
export function classify(state: Landing["state"] | undefined, merged: boolean) {
  if (state === "verified_live") return "live";
  if (state === "superseded") return "superseded";
  if (merged) return "merged";
  return state ? "unfinished" : "unknown";
}

export function createLanding(bb: BbPluginApi, reviews: ReviewPipeline, verification: VerificationRegistry,
  slot: ReturnType<typeof teamInstallSlot>, home = homedir(), runnerEnv = env,
  slips?: Pick<ReturnType<typeof createTaskSlips>, "list" | "reopenConflict">) {
  const command = runCommand.bind(null, runnerEnv);
  const gating = () => slips?.list(true).some(s => s.state === "gating");
  const root = join(home, "CrystalBots");
  const path = join(root, "dist/server.js");
  const backups = join(home, ".bb", "landing-builds");
  const git = (...args: string[]) => command(root, "git", ...args);
  const kv = bb.storage.kv;
  const save = (r: Landing) => kv.set(landingKey(r.threadId, r.revision), landingRecord.parse(r));
  const records = async () => Promise.all((await kv.list(landingPrefix)).map(async k => landingRecord.parse(await kv.get(k))));
  let digest: string | null = null;
  try { digest = createHash("sha256").update(readFileSync(path)).digest("hex"); } catch { /* non-local host */ }
  async function approved(id: string) {
    const [review, job] = await Promise.all([reviews.get(id), verification.getJob(id)]);
    const packet = review?.packet;
    if (!review?.localGate || review.kind !== "code" || review.stage !== "passed" || !packet ||
        job?.review !== "passed" || job.target.pluginId !== "running-threads-plus" || job.target.installPath !== path ||
        job.target.hostId !== packet.hostId || packet.hostId !== (await bb.sdk.system.config()).primaryHostId) return;
    return packet;
  }
  // After a failed rollback nobody knows what is running, wherever main ended up. Hold
  // landings until a later one is proven live or the running code is proven to match main.
  async function rollbackUnresolved(rows: Landing[]) {
    const settled = Math.max(0, ...(await records()).filter(r => r.state === "verified_live").map(r => r.started));
    if (!rows.some(r => r.state === "failed" && r.error?.startsWith("Rollback failed") && r.started > settled)) return false;
    try {
      await promisify(execFile)("node", ["src/workflows/landing-runner.ts", "prove", await git("rev-parse", "HEAD")],
        { cwd: root, env: runnerEnv, timeout: 120000 });
      return false;
    } catch (error) {
      bb.log.warn("Landings wait after a failed rollback: " + String(error).slice(0, 500));
      return true;
    }
  }
  const retryKey = (r: Landing) => "landing-retry:v1:" + r.threadId + ":" + r.revision;
  const retry = (r: Landing) => kv.get<{count: number; after: number}>(retryKey(r));
  async function enqueue(threadId: string) {
    const packet = await approved(threadId);
    if (!packet) return;
    const prior = await kv.get<Landing>(landingKey(threadId, packet.revision));
    if (prior && prior.state !== "failed" && prior.state !== "rolled_back") return;
    if (prior && await rollbackUnresolved([prior])) return;
    if (prior) await kv.delete(retryKey(prior));
    await save({ threadId, path, hostId: packet.hostId, revision: packet.revision, state: "approved", started: Date.now() });
  }
  const conflictPrefix = "landing-conflict:v1:";
  type ConflictNotice = { id: string; worker: string; revision: string; version: number; message: string };
  async function deliverConflict(key: string) {
    const notice = await kv.get<ConflictNotice>(key);
    if (!notice || !slips) return;
    const { id, worker, revision, version, message } = notice;
    const job = await reviews.get(worker);
    const slip = slips.list().find(s => s.id === id);
    if (job?.packet?.revision === revision && slip?.workerThread === worker &&
        ((slip.state === "done" && slip.version === version && slips.reopenConflict(id, worker)) ||
         (slip.state === "working" && slip.version === version + 1))) {
      // Send first to avoid losing the wakeup. A crash after acceptance but
      // before deletion can repeat it because the send and KV write aren't atomic.
      await reportToParent(bb, worker, message);
    }
    await kv.delete(key);
  }
  async function finish(row: Landing, reason?: "transient" | "conflict") {
    if (reason === "transient") {
      const count = ((await retry(row))?.count ?? 0) + 1;
      if (count <= 2) {
        await kv.set(retryKey(row), { count, after: Date.now() + count * 60000 });
        await save({ ...row, state: "approved" });
        return;
      }
    }
    // Capture ownership before publishing readiness. A concurrent scan can
    // deliver and remove the pending batch as soon as the terminal row is saved.
    const batch = await reviews.pendingBatch(row.threadId);
    // A terminal row can trigger the parent batch immediately. Journal the
    // worker handoff before publishing it, even if the slip is still closed.
    let key: string | undefined;
    if (slips && reason === "conflict") {
      const review = await reviews.get(row.threadId);
      const patch = review?.packet?.artifacts[0]?.path;
      if (review?.localGate && review.packet?.revision === row.revision && patch) {
        const id = basename(dirname(patch));
        const slip = slips.list().find(s => s.id === id);
        if (slip?.state === "done") {
          key = conflictPrefix + row.threadId + ":" + row.revision;
          await kv.set(key, { id, worker: row.threadId, revision: row.revision, version: slip.version,
            message: row.error +
              "\nYour slip is open again. Resolve the conflict on current main in your worktree, test, commit and run bb team complete --base main --json for fresh review.",
          } satisfies ConflictNotice);
        }
      }
    }
    await save(row);
    if (batch) await batch.scan(row.threadId);
    if (key) await deliverConflict(key).catch(error => bb.log.warn("Landing conflict handoff failed: " + String(error)));
    const job = await reviews.get(row.threadId);
    if (job?.packet?.revision !== row.revision) return;
    const live = row.state === "verified_live";
    const message = (live ? "Landed & verified live" : "Landing failed: " + row.error) + " @thread:" + row.threadId;
    // Respect stuck-only parents. A success is recorded without starting a turn.
    if (!batch && job.parentId && (job.completionNotice ?? job.alerts) && (!live || job.notify)) {
      await reportToParent(bb, job.parentId, message).catch(error =>
        bb.log.warn("Landing notice delivery unconfirmed for " + row.threadId + ": " + String(error)));
    } else bb.log.info(message);
  }

  async function patchId(base: string, tip: string) {
    const options = { cwd: root, env: runnerEnv, timeout: 30000, maxBuffer: 8 * 1024 * 1024 };
    // Preserve whitespace changes too, including indentation in executable code.
    const run = promisify(execFile);
    const { stdout: diff } = await run("git", ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", base, tip],
      { ...options, encoding: "buffer" });
    const patch = run("git", ["patch-id", "--verbatim"], options);
    const input = patch.child.stdin!;
    const written = new Promise<void>((resolve, reject) => {
      input.once("error", reject);
      input.end(diff, resolve);
    });
    const [{ stdout }] = await Promise.all([patch, written]);
    const id = stdout.split(" ")[0];
    if (!id) throw Error("Needs re-review: empty patch ID");
    return id;
  }

  async function rebase(dir: string, base: string, reviewed: string, previous: string) {
    // The gate pins a tree, not a commit. Replay only the reviewed range.
    const history = await git("log", "--format=%H %T", reviewed);
    const ancestor = history.split("\n").find(line => line.endsWith(" " + base))?.split(" ")[0];
    if (!ancestor) throw Error("Reviewed base tree missing from history. Needs re-review.");
    const source = join(dir, "rebase");
    await git("worktree", "add", "--detach", source, reviewed);
    try {
      await git("-C", source, "-c", "rerere.enabled=false", "rebase", "--no-update-refs", "--onto", previous, ancestor);
    } catch (error) {
      const conflicts = await git("-C", source, "diff", "--name-only", "--diff-filter=U");
      await git("-C", source, "rebase", "--abort").catch(() => {});
      if (conflicts) throw new RebaseConflict("Rebase conflict in " + conflicts);
      throw error;
    }
    const tip = await git("-C", source, "rev-parse", "HEAD");
    if (tip === previous || await patchId(base, reviewed) !== await patchId(previous, tip))
      throw Error("Needs re-review: rebased patch differs from the approved diff. Submit a new review against main.");
    await symlink(join(root, "node_modules"), join(source, "node_modules"), "dir");
    return { source, tip };
  }

  async function cleanup(dir: string) {
    const source = join(dir, "rebase");
    if ((await git("worktree", "list", "--porcelain")).split("\n").includes("worktree " + source))
      await git("worktree", "remove", "--force", source);
  }

  async function launch(...args: string[]) {
    const child = spawn("node", args, { cwd: root, env: runnerEnv, stdio: "ignore" });
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("spawn", resolve);
    });
  }

  async function execute(r: Landing) {
    const missing = missingTool(runnerEnv.PATH);
    if (missing) return finish({ ...r, state: "failed", error: "Missing executable: " + missing }, "transient");
    await mkdir(backups, { recursive: true, mode: 0o700 });
    const dir = await mkdtemp(join(backups, "build-"));
    const owner = "landing:" + dir;
    if ((await slot.tryAcquire(owner)).owner !== owner) return;
    let launched = false;
    try {
      delete r.error;
      r.undoHandle = join(dir, "dist");
      r.started = Date.now();
      r.state = "integrating";
      await save(r);
      const packet = await approved(r.threadId);
      if (packet?.revision !== r.revision) throw Error("Approval changed");
      const { source, base } = packet;
      const reviewed = await git("-C", source, "rev-parse", "HEAD");
      const previous = await git("rev-parse", "HEAD");
      if (source === root || await git("-C", source, "rev-parse", "--path-format=absolute", "--git-common-dir") !==
          await git("rev-parse", "--path-format=absolute", "--git-common-dir") || await git("branch", "--show-current") !== "main" ||
          await git("status", "--porcelain") || await git("-C", source, "status", "--porcelain") ||
          !await workspaceMatches(source, base, r.revision) || await git("-C", source, "rev-parse", "HEAD") !== reviewed) throw Error("Main or reviewed workspace drifted");
      let candidate = source;
      r.commitSha = reviewed;
      if (await git("rev-parse", "HEAD^{tree}") !== base || await git("merge-base", previous, reviewed) !== previous) {
        const result = await rebase(dir, base, reviewed, previous);
        candidate = result.source;
        r.commitSha = result.tip;
      }
      r.state = "testing";
      await save(r);
      for (const args of [["run", "check"], ["test"], ["run", "build"]]) await command(candidate, "npm", ...args);
      if (candidate !== source) await unlink(join(candidate, "node_modules"));
      if ((await approved(r.threadId))?.revision !== r.revision || !await workspaceMatches(source, base, r.revision))
        throw Error("Review changed during tests");
      // Use the currently trusted runner, even when this patch changes the runner itself.
      const script = join(dir, "runner.mts");
      await writeFile(script, await git("show", previous + ":src/workflows/landing-runner.ts"));
      r.state = "installing";
      await save(r);
      // A gate may have started during the build. Leave the approval queued.
      if (gating()) return await save({ ...r, state: "approved" });
      await launch(script, dir, candidate, r.commitSha, previous);
      launched = true;
    } catch (error) {
      // execFile puts stderr in the message and exposes stdout separately.
      const message = error instanceof Error ? error.message : String(error);
      const stdout = error instanceof Error && "stdout" in error && typeof error.stdout === "string" ? error.stdout : "";
      const diagnostic = stripVTControlCharacters(message + "\n" + stdout)
        .replace(/-----BEGIN ((?:[A-Z0-9 ]+ )?PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g, "[details redacted]")
        .split("\n")
        .map(line => sensitive(line) ? "[details redacted]" : line)
        .join("\n")
        .trimEnd()
        .slice(-500);
      const missingToolAtSpawn = (error as NodeJS.ErrnoException).code === "ENOENT" && /^spawn (git|node|npm) ENOENT/.test(message);
      await finish({ ...r, state: "failed", error: diagnostic },
        error instanceof RebaseConflict ? "conflict" : missingToolAtSpawn ? "transient" : undefined);
    } finally {
      if (!launched) {
        try { await cleanup(dir); } finally { await slot.release(owner); }
      }
    }
  }
  async function reconcile(rows: Landing[]) {
    let owner = (await slot.status()).owner;
    if (!owner) {
      // A lost reservation must still go through the same journal and restore checks.
      const orphan = rows.find(r => ["integrating", "testing", "installing"].includes(r.state) &&
        r.undoHandle?.startsWith(join(backups, "build-")));
      if (orphan) {
        if (orphan.state !== "installing" && Date.now() - orphan.started >= 25 * 60000) {
          await finish({ ...orphan, state: "failed", error: "Landing interrupted during " + orphan.state }, "transient");
          return;
        }
        const reserved = "landing:" + dirname(orphan.undoHandle!);
        owner = (await slot.tryAcquire(reserved)).owner;
        if (owner !== reserved) return;
      }
    }
    if (!owner?.startsWith("landing:")) return;
    const dir = owner.slice("landing:".length);
    const row = rows.find(r => r.undoHandle === join(dir, "dist"));
    if (row && ["integrating", "testing", "installing"].includes(row.state)) {
      const read = (name: string) => readFile(join(dir, name), "utf8").catch(e => {
        if (e.code !== "ENOENT") throw e;
        return null;
      });
      // Look for the runner before its result, so one that just finished is not taken for dead.
      const script = join(dir, "runner.mts");
      const running = await command(root, "pgrep", "-f", script).then(() => true, e => {
        if (e.code !== 1) throw e;
        return false;
      });
      const raw = await read("result");
      if (!raw && (running || Date.now() - row.started < 25 * 60000)) return;
      const previous = raw ? null : await read("previous-commit");
      if (previous) {
        if (gating()) return;
        // The runner died once it could touch main. Keep the slot until a new one has put things back.
        await launch(script, dir, "", row.commitSha!, previous.trim(), "recover");
        return;
      }
      const result = raw ? JSON.parse(raw) : { state: "failed", error: "Landing interrupted. Check snapshot before retry." };
      if (!["verified_live", "rolled_back", "failed"].includes(result.state)) throw Error("Invalid landing result");
      const landed = landingRecord.parse({ ...row, state: result.state, proof: result.proof, error: result.error });
      // Only a verified restore can retry after the source swap.
      const toolFailure = /^spawnSync (bb|git) (ENOENT|EACCES|ETIMEDOUT)\b/.test(landed.error ?? "");
      const interrupted = !raw || toolFailure || (landed.state === "rolled_back" && landed.error === "Landing interrupted");
      await finish(landed, interrupted ? "transient" : undefined);
      if (landed.state === "verified_live") {
        for (const older of rows) {
          if (older.started >= row.started || older.hostId !== row.hostId || older.path !== row.path ||
              !["approved", "failed", "rolled_back"].includes(older.state)) continue;
          // A shared install path alone is never evidence that another fix shipped.
          if (older.revision !== row.revision && !(older.commitSha && await command(root, "git",
              "merge-base", "--is-ancestor", older.commitSha, landed.commitSha!).then(() => true, () => false))) continue;
          await save({ ...older, state: "superseded", replacedBy: row.threadId });
        }
      }
    }
    try {
      if (row && dir.startsWith(join(backups, "build-"))) await cleanup(dir);
    } finally { await slot.release(owner); }
  }
  let active: Promise<void> | undefined;
  async function processQueue(run: boolean) {
    if (active) return active;
    active = (async () => {
      for (const key of await kv.list(conflictPrefix)) {
        await deliverConflict(key).catch(error => bb.log.warn("Landing conflict handoff failed: " + String(error)));
      }
      await reconcile(await records());
      if (!run || gating() || (await slot.status()).owner) return;
      const rows = await records();
      for (const next of rows.filter(r => r.state === "approved").sort((a,b) => a.started - b.started)) {
        if (((await retry(next))?.after ?? 0) > Date.now()) continue;
        if (!await rollbackUnresolved(rows)) await execute(next);
        break;
      }
    })().finally(() => { active = undefined; });
    return active;
  }
  async function audit() {
    const rows = await records();
    return Promise.all((await verification.listJobs()).map(async job => {
      const review = await reviews.get(job.threadId);
      const row = rows.find(r => r.threadId === job.threadId && r.revision === review?.packet?.revision);
      const merged = !!row?.commitSha && await command(root, "git", "merge-base", "--is-ancestor", row.commitSha, "main").then(() => true, () => false);
      const status = classify(row?.state, merged);
      return { threadId: job.threadId, status: status === "unknown" && job.review === "pending" ? "unfinished" : status };
    }));
  }
  return { enqueue, processQueue, audit, records, probe: async () => ({ artifact, digest, slot: (await slot.status()).owner }) };
}
export type LandingEngine = ReturnType<typeof createLanding>;
