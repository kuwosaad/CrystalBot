import { execFile } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

export interface Program {
  uid: number; ppid: number; pid: number; start: string; age: number;
  exe: string; argv0: string; args: string[]; env: Record<string, string>;
}
type Directory = "present" | "missing" | "unknown";
interface Host {
  uid: number;
  list(): Promise<Program[]>;
  read(pid: number): Promise<Program | undefined>;
  directory(path: string): Directory;
  signal(pid: number, signal: "SIGTERM" | "SIGKILL"): void;
  grace(): Promise<void>;
  log(message: string): void;
}

// Accept the system /tmp aliases and this user's macOS temporary directory.
// Never follow links below a trusted root, even when the target is missing.
function tempPath(path: string) {
  if (!path || !/^\/[\w./-]+$/.test(path) || /\/(?:\.|\.\.|\.bb|work)(?:\/|$)/i.test(path)) return;
  const normalized = path.replace(/^\/private\/(tmp|var)\//, "/$1/");
  const local = tmpdir().replace(/^\/private\//, "/");
  const root = normalized.startsWith("/tmp/") ? "/tmp" :
    /^\/var\/folders\/[\w-]+\/[\w-]+\/T$/.test(local) && normalized.startsWith(local + "/") ? local : undefined;
  if (!root) return;
  const parts = normalized.slice(root.length + 1).split("/");
  if (parts.every(Boolean)) return { root, parts };
}

export function directory(path: string): Directory {
  const temp = tempPath(path);
  if (!temp) return "unknown";
  let current: string;
  try { current = realpathSync(temp.root); } catch { return "unknown"; }
  if (current !== temp.root && current !== "/private" + temp.root) return "unknown";
  try {
    const live = realpathSync(join(homedir(), ".bb"));
    const dir = join(current, ...temp.parts);
    if ((dir + "/").startsWith(live + "/") || (live + "/").startsWith(dir + "/")) return "unknown";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "unknown";
  }
  for (const part of temp.parts) {
    current = join(current, part);
    try {
      if (!lstatSync(current).isDirectory()) return "unknown";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unknown";
    }
  }
  return "present";
}

function target({ exe, args, env }: Program) {
  if (args.some(arg => /\b3888[567]\b/.test(arg))) return;
  if (basename(exe) === "node") {
    // The real runtimes have no data directory in argv. Their launchers pass
    // it in the environment. Only the listening port for this role counts.
    const script = args.filter(a => !["--use-system-ca", "--use-env-proxy"].includes(a));
    let port: string | undefined;
    const dir = env.BB_DATA_DIR;
    if (script.length === 1 && script[0].endsWith("/bb-app/server/dist/index.js")) port = env.BB_SERVER_PORT;
    else if (script.length === 1 && script[0].endsWith("/bb-app/host-daemon/dist/daemon-bundle.mjs")) port = env.BB_HOST_DAEMON_PORT;
    else if (script[0]?.endsWith("/bb-app/dist/bb-server.js") && script.length === 7 &&
      script[1] === "--data-dir" && script[2] === dir && script[3] === "--server-bind-host" &&
      script[4] === "127.0.0.1" && script[5] === "--server-port") port = script[6];
    else if (script[0]?.endsWith("/bb-app/dist/bb-host-daemon.js") && script.length === 6 &&
      script[1] === "join" && script[2] === "--server-url" && /^http:\/\/127\.0\.0\.1:\d+$/.test(script[3]) &&
      script[4] === "--host-daemon-port") port = script[5];
    if (!port || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535 || /^3888[567]$/.test(port)) return;
    return { dir, kind: "BB" };
  }
  if (!["Google Chrome", "Chromium", "Brave Browser", "chrome", "chrome-headless-shell"].includes(basename(exe))) return;
  if (args.some(a => /^--(?:profile-directory|type|no-headless|disable-headless)(=|$)/.test(a) || a === "--")) return;
  const modes = args.filter(a => a.startsWith("--headless"));
  const profiles = args.filter(a => a.startsWith("--user-data-dir"));
  if (modes.length !== 1 || !/^--headless(?:=new|=old)?$/.test(modes[0]) ||
      profiles.length !== 1 || !profiles[0].startsWith("--user-data-dir=")) return;
  const dir = profiles[0].slice("--user-data-dir=".length);
  if (basename(exe) === "Brave Browser" && !/\/bb-shot-[a-zA-Z0-9]{6}$/.test(dir)) return;
  return { dir, kind: "headless browser" };
}

function eligible(row: Program, host: Host) {
  if (!Number.isSafeInteger(row.pid) || row.pid <= 1 || row.uid !== host.uid || row.ppid !== 1 || !row.start || !Number.isFinite(row.age) || row.age < 0) return;
  const candidate = target(row);
  if (!candidate || !tempPath(candidate.dir)) return;
  const state = host.directory(candidate.dir);
  if (state === "missing") return candidate.kind + " (folder gone)";
  const ttl = row.env.BB_ISO_TTL_SECONDS ?? "7200";
  if (state === "present" && /^[1-9]\d{0,8}$/.test(ttl) && row.age >= Number(ttl)) return candidate.kind + " (expired)";
}

export async function sweepPrograms(host: Host) {
  const waiting: Program[] = [];
  async function stop(before: Program, signal: "SIGTERM" | "SIGKILL") {
    const row = await host.read(before.pid);
    if (!row || row.pid !== before.pid || row.start !== before.start || row.exe !== before.exe || row.argv0 !== before.argv0 ||
        JSON.stringify(row.args) !== JSON.stringify(before.args) || JSON.stringify(row.env) !== JSON.stringify(before.env)) return;
    const reason = eligible(row, host);
    if (!reason) return;
    try { host.signal(row.pid, signal); } catch { return; }
    host.log(`QA cleanup: ${signal} sent to ${reason}, pid ${row.pid}`);
    return true;
  }
  for (const row of await host.list()) {
    if (eligible(row, host) && await stop(row, "SIGTERM")) waiting.push(row);
  }
  if (!waiting.length) return;
  await host.grace();
  for (const row of waiting) await stop(row, "SIGKILL");
}

// macOS ps flattens argument boundaries. KERN_PROCARGS2 preserves them and
// exposes BB_DATA_DIR for orphaned runtimes. Read only shortlisted PIDs and
// never pipe a process's whole environment back to the plugin or logs.
const inspect = String.raw`
import ctypes as c, json, sys
lib = c.CDLL(None)
for pid in map(int, sys.argv[1:]):
    buf = c.create_string_buffer(1024 * 1024)
    size = c.c_size_t(len(buf))
    if lib.sysctl((c.c_int * 3)(1, 49, pid), 3, buf, c.byref(size), None, 0): continue
    data = buf.raw[:size.value]
    count = int.from_bytes(data[:4], "little")
    exe, _, rest = data[4:].partition(b"\0")
    items = rest.lstrip(b"\0").split(b"\0")
    if not 0 < count < len(items): continue
    env = {}
    for item in items[count:]:
        if not item: break
        key, _, value = item.partition(b"=")
        if key in (b"BB_DATA_DIR", b"BB_SERVER_PORT", b"BB_HOST_DAEMON_PORT", b"BB_ISO_TTL_SECONDS"):
            env[key.decode()] = value.decode(errors="replace")
    print(json.dumps(dict(pid=pid, exe=exe.decode(errors="replace"),
        argv0=items[0].decode(errors="replace"), args=[v.decode(errors="replace") for v in items[1:count]], env=env)))
`;
const execute = promisify(execFile);
export async function programs(pid?: number): Promise<Program[]> {
  const options = { timeout: 3000, maxBuffer: 8 * 1024 * 1024, env: { LC_ALL: "C" } };
  const selection = pid ? ["-ww", "-p", String(pid)] : ["-axww"];
  const { stdout } = await execute("/bin/ps", [...selection, "-o", "uid=,ruid=,ppid=,pid=,lstart=,etime=,command="], options);
  const candidates = new Map<number, Pick<Program, "uid" | "ppid" | "start" | "age">>();
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+\1\s+1\s+(\d+)\s+(\w{3} \w{3} +\d+ \d\d:\d\d:\d\d \d{4})\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const [, uid, id, start, d, h, m, s, cmd] = match;
    if (+uid !== process.getuid?.() || (!cmd.includes("/bb-app/") && !cmd.includes("--headless"))) continue;
    const age = Number(d ?? 0) * 86400 + Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s);
    candidates.set(+id, { uid: +uid, ppid: 1, start, age });
  }
  if (!candidates.size) return [];
  const result = await execute("/usr/bin/python3", ["-I", "-c", inspect, ...Array.from(candidates.keys(), String)], options);
  return result.stdout.trim().split("\n").filter(Boolean).map(line => {
    const row = JSON.parse(line);
    return { ...row, ...candidates.get(row.pid) };
  });
}

// Check the actual listeners too, regardless of what the arguments claim.
// If inspection fails, leave the PID alone.
export async function readUnprotected(pid: number) {
  try {
    const { stdout } = await execute("/usr/sbin/lsof", ["-nP", "-t", "-iTCP:38885-38887", "-sTCP:LISTEN"], { timeout: 3000 });
    if (stdout.trim().split(/\s+/).includes(String(pid))) return;
    return (await programs(pid))[0];
  } catch { return; }
}

export async function sweepLocalPrograms(log: (message: string) => void) {
  if (process.platform !== "darwin" || !process.getuid || process.env.VITEST) return;
  await sweepPrograms({
    uid: process.getuid(), list: programs, directory,
    read: readUnprotected,
    signal: (pid, signal) => process.kill(pid, signal), grace: () => sleep(5000), log,
  });
}
