// Own the browser here so even SIGKILL of shot.mjs closes our IPC channel
// and starts cleanup. Only signal the ChildProcess we spawned.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const profile = mkdtempSync(join(tmpdir(), "bb-shot-"));
const browser = spawn(process.env.BRAVE_BIN ?? "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", [
  "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-sync",
  "--disable-background-networking", "--disable-component-update",
  `--user-data-dir=${profile}`, "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", "about:blank",
], { stdio: "ignore" });

let force;
function stop() {
  if (force || browser.exitCode !== null || browser.signalCode !== null) return;
  browser.kill("SIGTERM");
  force = setTimeout(() => browser.kill("SIGKILL"), 3000).unref();
}
for (const event of ["disconnect", "SIGINT", "SIGTERM", "SIGHUP"]) process.on(event, stop);
browser.on("error", (error) => { console.error(error.message); stop(); });
browser.once("close", () => {
  clearTimeout(force);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  if (process.connected) process.disconnect();
});
if (process.connected) process.send(profile, (error) => { if (error) stop(); });
else stop();
