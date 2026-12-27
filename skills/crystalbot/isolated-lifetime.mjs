// The launcher can exit without forwarding signals. Load this into both it
// and its actual BB runtime, then stop propagating it to unrelated tools.
import { statSync } from "node:fs";

const launcher = /\/bb-(server|host-daemon)\.js$/.test(process.argv[1] ?? "");
const parent = process.ppid;
const dir = process.env.BB_DATA_DIR;
const identity = process.env.BB_ISO_FOLDER;
const deadline = Number(process.env.BB_ISO_DEADLINE);
if (!launcher) {
  if (process.env.BB_ISO_OLD_OPTIONS) process.env.NODE_OPTIONS = process.env.BB_ISO_OLD_OPTIONS;
  else delete process.env.NODE_OPTIONS;
}

function expired() {
  if (Date.now() >= deadline || (!launcher && process.ppid !== parent)) return true;
  try {
    const { dev, ino } = statSync(dir, { bigint: true });
    return `${dev}:${ino}` !== identity;
  } catch (error) {
    return error.code === "ENOENT";
  }
}
const timer = setInterval(() => {
  if (!expired()) return;
  clearInterval(timer);
  process.kill(process.pid, "SIGTERM");
  setTimeout(() => process.kill(process.pid, "SIGKILL"), 5000).unref();
}, 1000).unref();
