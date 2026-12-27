#!/usr/bin/env node
// Headless screenshot of a bb page. Starts its own headless Brave with a
// throwaway profile, so nothing appears on screen and no real profile is used.
//
//   node shot.mjs --url http://127.0.0.1:51253/ --out /abs/out.png \
//     [--width 1280] [--height 900] [--mobile] [--wait 'css'] [--click 'css']... \
//     [--timeout 15000] [--scheme light|dark]
//
// --wait and --click run in the order given, so `--click A --wait B` clicks A,
// then waits for B to appear. Both wait for a visible element; repeatable.
// --mobile emulates a 390x844 phone unless --width/--height are given.
import "../../../scripts/exit-with-parent.mjs";
import { fork } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const args = { steps: [] };
for (let i = 2; i < process.argv.length; i++) {
  const key = process.argv[i];
  const next = () => process.argv[++i];
  if (key === "--url") args.url = next();
  else if (key === "--out") args.out = next();
  else if (key === "--scheme") args.scheme = next();
  else if (key === "--width") args.width = Number(next());
  else if (key === "--height") args.height = Number(next());
  else if (key === "--mobile") args.mobile = true;
  else if (key === "--wait") args.steps.push(["wait", next()]);
  else if (key === "--click") args.steps.push(["click", next()]);
  else if (key === "--timeout") args.timeout = Number(next());
  else throw new Error(`Unknown option ${key}`);
}
if (!args.url || !args.out) {
  console.error("Usage: node shot.mjs --url <url> --out <file.png> [--mobile] [--wait css] [--click css]...");
  process.exit(2);
}
const width = args.width ?? (args.mobile ? 390 : 1280);
const height = args.height ?? (args.mobile ? 844 : 900);
const timeout = args.timeout ?? 15000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const owner = fork(new URL("./shot-browser.mjs", import.meta.url), [], { execArgv: [] });
const closed = new Promise((resolve) => owner.once("exit", resolve));
let ws;
async function cleanup() {
  try { ws?.close(); } catch {}
  if (owner.connected) owner.disconnect();
  await closed;
}
const withTimeout = (promise, ms, what) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms); })])
    .finally(() => clearTimeout(timer));
};
// Last-resort guard: whatever hangs, Brave and its temp profile are removed.
const deadline = setTimeout(async () => {
  console.error("shot.mjs: overall time limit reached");
  process.exitCode = 1;
  await cleanup();
  process.exit(1);
}, timeout * (4 + args.steps.length));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, async () => { await cleanup(); process.exit(130); });

try {
  const profile = await new Promise((resolve, reject) => {
    owner.once("message", resolve);
    owner.on("error", reject);
    closed.then(() => reject(new Error("Browser owner exited.")));
  });
  const portFile = join(profile, "DevToolsActivePort");
  for (let t = 0; !existsSync(portFile); t += 100) {
    if (owner.exitCode !== null || t > timeout) throw new Error("Headless Brave did not start.");
    await sleep(100);
  }
  await sleep(100);
  const [port, path] = readFileSync(portFile, "utf8").trim().split("\n");
  ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await withTimeout(new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("CDP connect failed."));
  }), timeout, "CDP connect");
  let nextId = 1;
  const pending = new Map();
  const failAll = (reason) => {
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error(`${p.method}: ${reason}`)); }
    pending.clear();
  };
  ws.onclose = () => failAll("browser connection closed");
  ws.onerror = () => failAll("browser connection error");
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    const p = msg.id && pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    clearTimeout(p.timer);
    msg.error ? p.reject(new Error(`${p.method}: ${msg.error.message}`)) : p.resolve(msg.result);
  };
  // Every request times out, so a stalled browser can't block cleanup.
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (ws.readyState !== WebSocket.OPEN) return reject(new Error(`${method}: browser connection is closed`));
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method}: no reply in ${timeout} ms`)); }, timeout);
    pending.set(id, { resolve, reject, method, timer });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  await page("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: args.mobile ? 2 : 1, mobile: !!args.mobile });
  if (args.scheme) await page("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: args.scheme }] });
  await page("Page.navigate", { url: args.url });

  const rectOf = async (selector) => {
    const { result } = await page("Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => { const el = document.querySelector(${JSON.stringify(selector)});
        if (!el || !el.checkVisibility()) return null; el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    });
    return result.value;
  };
  const waitFor = async (selector) => {
    for (let t = 0; t <= timeout; t += 250) {
      const rect = await rectOf(selector);
      if (rect) return rect;
      await sleep(250);
    }
    throw new Error(`Timed out waiting for ${selector}`);
  };

  await sleep(1500);
  for (const [kind, selector] of args.steps) {
    const { x, y } = await waitFor(selector);
    if (kind === "wait") continue;
    await page("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await page("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await page("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    await sleep(800);
  }
  await sleep(500);
  const { data } = await page("Page.captureScreenshot", { format: "png", fromSurface: true, captureBeyondViewport: false });
  writeFileSync(args.out, Buffer.from(data, "base64"));
  console.log(`Saved ${args.out} (${width}x${height}${args.mobile ? ", phone" : ""})`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  await cleanup();
}
