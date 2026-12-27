// Node runs this file outside the plugin lifetime so a failed self-reload can still be undone.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, readdirSync, readlinkSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

type Step = () => Promise<void>;
type Result = { state: "verified_live" } | { state: "failed" | "rolled_back"; error: string };
export async function installBuild(steps: {
  acquire: Step; snapshot: Step; install: Step; verify: Step;
  restore: Step; verifyRestore: Step; release: (result: Result) => Promise<void>;
}) {
  let result: Result;
  try {
    await steps.acquire();
    await steps.snapshot();
    try {
      await steps.install();
      await steps.verify();
      result = { state: "verified_live" };
    } catch (error) {
      try {
        await steps.restore();
        await steps.verifyRestore();
      } catch (rollbackError) {
        throw Error("Rollback failed: live build unknown. " + (rollbackError as Error).message);
      }
      result = { state: "rolled_back", error: (error as Error).message.slice(0, 500) };
    }
  } catch (error) {
    result = { state: "failed", error: (error as Error).message.slice(0, 500) };
  }
  await steps.release(result);
  return result;
}

const sha256 = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const command = (bin: string, ...args: string[]) => execFileSync(bin, args, {
  encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"],
}).trim();
const git = (...args: string[]) => command("git", ...args);
const probe = () => JSON.parse(command("bb", "team", "landing", "status", "--probe", "--json"));

// Match BB's hashDirectoryListing. An added file can shadow an import without
// changing any of the files recorded by the old compiler.
function listing(path: string) {
  return sha256(readdirSync(path, { withFileTypes: true }).map(entry => {
    if (entry.isSymbolicLink()) return entry.name + "\0link\0" + readlinkSync(join(path, entry.name));
    return entry.name + "\0" + (entry.isDirectory() ? "directory" : "file");
  }).sort().join("\n"));
}

/** Throws unless the running plugin was compiled from exactly this commit and main is on it. */
function prove(commit: string) {
  // The running code names the file BB loaded it from and the hash it had at that moment.
  const { artifact } = probe();
  if (!artifact) throw Error("Running code is too old to name its build");
  // BB saves a build record beside that file with the hash of every source file it
  // compiled. Compare with the commit itself: the checkout may have changed and changed back.
  const build = JSON.parse(readFileSync(join(dirname(artifact.path), "build.json"), "utf8")) as
    { artifactDigest: string; tracked: { kind: string; path: string; digest?: string }[] };
  if (build.artifactDigest !== artifact.sha256 || sha256(readFileSync(artifact.path)) !== artifact.sha256) throw Error("Running code does not match its build record");
  const root = process.cwd() + "/";
  const directories = new Map(build.tracked.filter(t => t.kind === "directory").map(t => [t.path, t.digest]));
  const committed = new Set(git("ls-tree", "-r", "--name-only", "-z", commit).split("\0"));
  const inputs = build.tracked.filter(item => item.kind !== "directory" && item.path.startsWith(root) && !item.path.includes("/node_modules/"));
  if (!inputs.some(item => item.kind === "file" && item.path === root + "server.ts")) throw Error("BB's build record has no server.ts");
  for (const item of inputs) {
    const file = item.path.slice(root.length);
    if (item.kind === "file" && !directories.has(dirname(item.path))) throw Error("Missing directory record for " + file);
    const want = committed.has(file)
      ? sha256(execFileSync("git", ["show", commit + ":" + file], { timeout: 30000, maxBuffer: 64 * 1024 * 1024 })) : undefined;
    if (item.digest !== want) throw Error("Running code has a " + file + " that differs from " + commit);
  }
  for (const [path, digest] of directories) {
    if ((path === process.cwd() || path.startsWith(root)) && !path.includes("/node_modules") && listing(path) !== digest)
      throw Error("Running code has a different " + (path.slice(root.length) || "root") + " directory");
  }
  if (git("branch", "--show-current") !== "main" || git("rev-parse", "HEAD") !== commit ||
      git("status", "--porcelain")) throw Error("Main is not a clean checkout of " + commit);
}

/** Undoes an interrupted install instead of installing when `recover` is set. */
async function run(dir: string, source: string, commitSha: string, previous: string, recover: boolean) {
  const digest = (folder: string) => sha256(readFileSync(join(folder, "server.js")));
  const backup = join(dir, "dist");
  const next = join(dir, "candidate");
  const original = join(dir, "original");
  const buildPath = join(process.cwd(), "dist/server.js");
  const reload = () => {
    execFileSync("bb", ["plugin", "reload", "running-threads-plus"], { timeout: 120000, stdio: ["ignore", "ignore", "pipe"] });
  };
  const check = (expected: string, commit: string) => {
    if (probe().digest !== expected || digest("dist") !== expected) throw Error("Saved build digest mismatch");
    prove(commit);
  };
  let buildDigest = "";
  await installBuild({
      // Claim the reserved slot for exactly this attempt.
      acquire: async () => {
        const { slot, digest: running } = probe();
        if (slot !== "landing:" + dir || (!recover && running !== digest("dist"))) throw Error("Slot or running build changed");
      },
      snapshot: async () => {
        if (recover) return;
        if (previous === commitSha) throw Error("Cannot snapshot an already installed commit");
        // Undo and crash recovery need this commit as well as the saved dist.
        writeFileSync(join(dir, "previous-commit"), previous + "\n");
        cpSync("dist", backup, { recursive: true });
        cpSync(join(source, "dist"), next, { recursive: true });
        buildDigest = digest(next);
        if (git("branch", "--show-current") !== "main" || git("rev-parse", "HEAD") !== previous ||
            git("status", "--porcelain")) throw Error("Main changed before install");
        if (git("-C", source, "rev-parse", "HEAD") !== commitSha ||
            git("-C", source, "status", "--porcelain")) throw Error("Candidate checkout changed during build");
        git("merge-base", "--is-ancestor", previous, commitSha);
      },
      install: async () => {
        if (recover) throw Error("Landing interrupted");
        // Source first: the reload compiles whatever main holds at that moment.
        git("merge", "--ff-only", commitSha);
        renameSync("dist", original);
        renameSync(next, "dist");
        reload();
      },
      verify: async () => check(buildDigest, commitSha),
      // Reads progress from disk, so it also works after the first runner died.
      restore: async () => {
        const head = git("rev-parse", "HEAD");
        if (git("branch", "--show-current") !== "main" || (head !== commitSha && head !== previous))
          throw Error("Main moved to " + head + " during install and was left as is");
        if (head === commitSha) {
          // --keep refuses to overwrite local edits. Refresh first, or a file that was
          // touched and put back counts as an edit.
          git("update-index", "-q", "--refresh");
          git("diff", "--cached", "--quiet");
          git("reset", "--keep", previous);
        }
        if (existsSync(original)) {
          if (existsSync("dist")) renameSync("dist", join(dir, "rejected"));
          renameSync(original, "dist");
        }
        reload();
      },
      verifyRestore: async () => check(digest(backup), previous),
      release: async result => {
        // Publish atomically. The scheduled importer retries if reload interrupts the CLI.
        const proof = result.state === "verified_live" ? {
          buildPath, buildDigest, commitSha, verifiedAt: new Date().toISOString(), undoHandle: backup,
        } : undefined;
        writeFileSync(join(dir, "pending"), JSON.stringify({ ...result, proof }));
        renameSync(join(dir, "pending"), join(dir, "result"));
        command("bb", "team", "landing", "record", "--json");
      },
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , dir, source, commit, previous, mode] = process.argv;
  // `prove <commit>` is read-only. Anything else is an install or its recovery.
  if (dir === "prove") prove(source);
  else void run(dir, source, commit, previous, mode === "recover");
}
