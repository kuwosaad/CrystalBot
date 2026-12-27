import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { landingKey, landingPrefix, landingRecord } from "../workflows/landing-contract";

type Slip = { workerThread: string | null; state: string; createdAt: number };
export function cancelled(slips: Slip[]) {
  const latest = new Map<string, Slip>();
  const open = new Set<string>();
  for (const slip of slips) {
    const id = slip.workerThread;
    if (!id) continue;
    if (slip.state !== "done" && slip.state !== "cancelled") open.add(id);
    const prior = latest.get(id);
    if (!prior || prior.createdAt < slip.createdAt) latest.set(id, slip);
    else if (prior.createdAt === slip.createdAt) open.add(id);
  }
  return new Set([...latest].filter(([id,s]) => !open.has(id) && s.state === "cancelled").map(([id]) => id));
}

type Target = { hostId: string; pluginId: string; installPath: string };
type Packet = { hostId: string; source: string; base: string; revision: string; artifacts: {path: string; sha256: string}[] };
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

// Only first-parent trees count. A merged branch can contain changes discarded during resolution.
async function history(cwd: string, tip: string) {
  const { stdout } = await promisify(execFile)("git", ["--no-replace-objects", "log", "--first-parent",
    "--diff-merges=first-parent", "--no-renames", "--raw", "--no-abbrev", "--reverse", "--format=%H %T", tip, "--"],
    {cwd, timeout: 4000, maxBuffer: 8 * 1024 * 1024});
  const commits: { id: string; tree: string; files: Map<string, string> }[] = [];
  for (const line of stdout.split("\n")) {
    if (/^[a-f0-9]{40} [a-f0-9]{40}$/.test(line)) {
      commits.push({ id: line.slice(0,40), tree: line.slice(41), files: new Map() });
    }
    const change = /^:\d+ (\d+) [a-f0-9]{40} ([a-f0-9]{40}) [AMD]\t(.+)$/.exec(line);
    if (change) commits.at(-1)?.files.set(change[3]!, change[1] + ":" + change[2]);
  }
  return commits;
}

const cache = new Map<string, ReturnType<typeof history>>();
function indexed(cwd: string, tip: string) {
  const key = JSON.stringify([cwd,tip]);
  if (cache.size >= 8 && !cache.has(key)) cache.clear();
  if (!cache.has(key)) cache.set(key, history(cwd,tip).catch(error => { cache.delete(key); throw error; }));
  return cache.get(key)!;
}

// The gate pins a patch SHA-256, not a commit. Match every path, mode and full blob
// postimage in one later tree, allowing unrelated files in a rebase or squash.
async function changes(packet: Packet) {
  const file = packet.artifacts.find(a => a.sha256 === packet.revision);
  if (!file || (await stat(file.path)).size > 8 * 1024 * 1024) return;
  const bytes = await readFile(file.path);
  if (!bytes.length || sha(bytes) !== packet.revision) return;
  const keys = new Map<string, string>();
  for (const part of bytes.toString().split(/^(?=diff --git )/m)) {
    const m = /^diff --git a\/(.+) b\/\1\n(?:(new file|deleted file) mode (100644|100755)\n)?index ([a-f0-9]{40})\.\.([a-f0-9]{40})(?: (100644|100755))?\n/.exec(part);
    if (!m || m[4] === m[5] || !(m[3] || m[6])) return;
    keys.set(m[1]!, (m[2] === "deleted file" ? "000000" : m[3] ?? m[6]) + ":" + m[5]);
  }
  return keys;
}

export function codeHistory(bb: BbPluginApi) {
  const kv = bb.storage.kv;
  async function load(target: Target, source: string) {
    const { primaryHostId } = await bb.sdk.system.config();
    if (target.hostId !== primaryHostId) return;
    if (target.pluginId === "titan-memory") {
      const plugin = (await bb.sdk.plugins.list()).plugins.find(p => p.id === target.pluginId && p.enabled && p.status === "running");
      if (!plugin?.rootDir.endsWith("/integrations/bb_titan_memory_plugin")) return;
      const tip = (await readFile(join(plugin.rootDir,"../../COMMIT"),"utf8")).trim();
      if (/^[a-f0-9]{7,40}$/.test(tip)) return {root: plugin.rootDir, commits: await indexed(source,tip)};
      return;
    }
    if (target.pluginId !== "running-threads-plus") return;
    const rows = await Promise.all((await kv.list(landingPrefix)).map(async key => {
      const r = landingRecord.safeParse(await kv.get(key)).data;
      return r?.state === "verified_live" && key === landingKey(r.threadId,r.revision) &&
        r.hostId === primaryHostId && r.path.endsWith("/dist/server.js") ? r : undefined;
    }));
    const latest = rows.filter(r => !!r).sort((a,b) => b.started - a.started)[0];
    if (latest?.commitSha) {
      const root = join(latest.path,"../..");
      return {root, commits: await indexed(root,latest.commitSha)};
    }
  }
  const histories = new Map<string, ReturnType<typeof load>>();
  return async (target: Target, packet: Packet, pin?: string) => {
    if (packet.hostId !== target.hostId || !/^[a-f0-9]{40}$/.test(packet.base)) return false;
    const key = "code-live:v1:" + sha(JSON.stringify([target.hostId,target.pluginId,target.installPath,packet.base,packet.revision,pin]));
    try {
      if (await kv.get(key) === true) return true;
      const group = JSON.stringify([target.hostId,target.pluginId]);
      if (!histories.has(group)) histories.set(group,load(target,packet.source));
      const live = await histories.get(group);
      if (!live) return false;
      const root = target.installPath.replace(/\/dist\/server\.js$/, "");
      // Memory installs move to a new timestamped directory on each upgrade.
      const family = (path: string) => path.replace(/\/\d{8}T\d+Z\/integrations\/bb_titan_memory_plugin$/, "/integrations/bb_titan_memory_plugin");
      if (root !== live.root && !(target.pluginId === "titan-memory" && family(root) === family(live.root))) return false;
      const base = live.commits.findIndex(c => c.tree === packet.base || c.id === packet.base);
      if (base < 0) return false;
      const keys = await changes(packet);
      if (!keys?.size) return false;
      const matched = new Set<string>();
      for (const commit of live.commits.slice(base + 1)) {
        for (const [path, value] of commit.files) {
          if (keys.get(path) === value) matched.add(path);
          else matched.delete(path);
        }
        if (matched.size === keys.size && (!pin || pin === packet.revision || pin === commit.id)) {
          await kv.set(key,true);
          return true;
        }
      }
    } catch { /* Missing local proof leaves the job visible. */ }
    return false;
  };
}
