import type { BbPluginApi, MessageDispatchHookContext } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { hasSystemLabel, reminder, typed } from "./rules";
import { score } from "./score";

type Reflex = "short" | "picture" | "stop";
export type Firing = { chat: string; reflex: Reflex; time: number; result: string };
type Access = (id: string) => Promise<"chief" | "agent" | null>;
interface Dependencies {
  access: Access;
  job(id: string): Promise<{ owner?: string; working: boolean; managed: boolean }>;
}
const prefix = "reflex:watch:";
const settings = "reflex:enabled:";
export function registerReflexes(bb: BbPluginApi, deps: Dependencies) {
  const kv = bb.storage.kv;
  const threads = bb.sdk.threads;
  const enabled = async (name: Reflex) => (await kv.get(settings + name)) !== false;
  async function allowed(id: string, name: Reflex) {
    try { return await enabled(name) ? await deps.access(id) : null; }
    catch { return null; }
  }
  async function record(chat: string, reflex: Reflex, result: string, key: string = crypto.randomUUID()) {
    if (!await allowed(chat, reflex)) return;
    const time = Date.now();
    await kv.set("reflex:event:" + reflex + ":" + chat + ":" + key, { chat, reflex, time, result });
  }

  function isReminder(input: readonly { type: string; visibility?: string; text?: string }[]) {
    return input.length === 1 && input[0].visibility === "agent-only" && input[0].text?.startsWith("[Private brevity]");
  }

  // A note must never be dispatched as a new turn, including on queue replay.
  const live = new Map<string, string>();
  function guard(context: MessageDispatchHookContext) {
    const blocks = context.input?.blocks;
    if (!blocks || context.initiator === "mixed" || !isReminder(blocks)) return;
    const note = blocks[0];
    if (context.attempt !== "join-turn" || note.type !== "text" || live.get(context.thread.id) !== note.text)
      return { action: "reject" as const, message: "Brevity note expired." };
  }

  async function short(id: string, generation: number) {
    const role = await allowed(id, "short");
    if (!role) return;
    const requests = await threads.events.list({ threadId: id, types: ["client/turn/requested"], order: "desc", limit: "4" });
    const [next, previous] = requests.filter(e => e.type === "client/turn/requested" && !isReminder(e.data.input));
    if (next?.type !== "client/turn/requested" || previous?.type !== "client/turn/requested" || !typed(next.data) || !typed(previous.data)) return;
    const events = await threads.events.list({
      threadId: id, types: ["item/completed", "turn/completed"], order: "desc", limit: "12",
      beforeSeq: String(next.seq), afterSeq: String(previous.seq)
    });
    const [end, ...items] = events;
    if (end?.type !== "turn/completed" || end.data.status !== "completed") return;
    const final = items.find(e => e.type === "item/completed" && e.data.item.type === "agentMessage" && !e.data.item.parentToolCallId);
    if (final?.type !== "item/completed" || final.data.item.type !== "agentMessage") return;
    const text = reminder(typed(previous.data), final.data.item.text, typed(next.data), role === "chief");
    if (!text || !await allowed(id, "short") || active.get(id) !== generation) return;
    live.set(id, text);
    try {
      const sent = await threads.send({ threadId: id, mode: "steer", input: [{ type: "text", visibility: "agent-only", mentions: [], text }] });
      await record(id, "short", sent.delivery, String(next.seq));
    } catch { await record(id, "short", "expired", String(next.seq)); }
    finally { if (active.get(id) === generation) live.delete(id); }
  }

  const active = new Map<string, number>();
  let counter = 0;
  const running = new Set<string>();
  async function stopped(id: string) {
    if (!await allowed(id, "stop") || running.has(id)) return;
    running.add(id);
    try {
      const thread = await threads.get({ threadId: id });
      if (thread.archivedAt || thread.deletedAt || (await threads.queuedMessages.list({ threadId: id })).length ||
        !["idle", "error"].includes(thread.status) || (await threads.interactions.list({ threadId: id })).some(i => i.status === "pending")) return;
      const job = await deps.job(id);
      const events = await threads.events.list({ threadId: id, types: ["turn/completed", "system/thread/interrupted", "client/turn/requested"], order: "desc", limit: "6" });
      const end = events.find(e => e.type === "turn/completed");
      const request = events.find(e => e.type === "client/turn/requested" && !isReminder(e.data.input));
      if (!end || request?.type !== "client/turn/requested" || request.seq > end.seq) return;
      const input = request.data;
      const followUp = input.systemMessageKind?.startsWith("child-") || input.retryOfRequestId ||
        (input.originPluginId === "running-threads-plus" && input.initiator === "user" &&
          input.input.some(b => b.type === "text" && !b.visibility));
      const helper = thread.parentThreadId && thread.parentNotifications !== "off";
      if (!job.working && !followUp && !helper && !typed(input)) return;
      const interruption = events.find(e => e.type === "system/thread/interrupted" && e.seq > request.seq);
      const reason = interruption?.type === "system/thread/interrupted" ? interruption.data.reason : null;
      if (reason === "manual-stop" || (end.data.status === "interrupted" && !reason)) return;
      const failed = end.data.status === "failed" || thread.status === "error";
      if (!failed && !reason && !job.working) return;
      // Automatic parent notifications cover failures. After a crash check actual delivery below.
      if (thread.parentThreadId && thread.parentNotifications !== "off" && failed && !reason) return;
      if (job.managed && !failed && !reason) return;
      if (failed) {
        if (await kv.get("rate-limit:incident:" + id)) return;
        const retry = await bb.sdk.plugins.callRpc({ pluginId: "provider-retry", method: "decision.get", input: { threadId: id }, outputSchema: z.unknown() }).catch(() => null);
        if (z.object({ decision: z.object({ kind: z.literal("retry") }) }).safeParse(retry).success) return;
      }
      if (request.data.input.some(b => b.type === "text" && b.visibility === "agent-only" && b.text.startsWith("Work stopped in @thread:"))) return;
      const owner = job.owner ?? thread.parentThreadId ?? id;
      if (!await allowed(owner, "stop") || !await allowed(id, "stop")) return;
      const key = "reflex:event:stop:" + id + ":" + end.seq;
      const prior = await kv.get<Firing>(key);
      if (prior?.result === "sent") return;
      // A restart may have lost the acknowledgement after BB accepted a notice.
      // Read the queue before history so a dispatch between reads is still seen.
      const marker = "Work stopped in @thread:" + id + " (event " + end.seq + ",";
      if (prior || owner !== id) {
        const queued = await threads.queuedMessages.list({ threadId: owner });
        const history = await threads.events.list({ threadId: owner, types: ["client/turn/requested"], order: "desc", limit: "100" });
        const mentions = (value: unknown) => JSON.stringify(value).includes(marker);
        if (queued.some(mentions) || history.some(mentions)) {
          await record(id, "stop", "sent", String(end.seq));
          return;
        }
        if (prior && history.length === 100 && history.at(-1)!.createdAt >= prior.time) return;
        if (owner !== id && (queued.some(row => row.senderThreadId === id || (row.initiator === "system" && JSON.stringify(row).includes(id))) ||
          history.some(row => row.type === "client/turn/requested" && row.createdAt >= end.createdAt &&
            (row.data.senderThreadId === id || (hasSystemLabel(row.data.systemMessageKind) && JSON.stringify(row.data).includes(id)))))) return;
      }
      const latest = await threads.get({ threadId: id });
      if (latest.status !== thread.status || (await threads.queuedMessages.list({ threadId: id })).length || active.has(id)) return;
      const why = reason ?? (failed ? "turn failed" : "ended with unfinished tracked work");
      // Keep the watch until send and acknowledgement both succeed.
      await record(id, "stop", "claimed", String(end.seq));
      if (!await kv.get(key)) return;
      await threads.send({
        threadId: owner, mode: "steer-if-supported", input: [{
          type: "text", visibility: "agent-only", mentions: [],
          text: marker + " " + why + "). Tell the owner once, check the last step and resume if safe."
        }]
      });
      await record(id, "stop", "sent", String(end.seq));
    } finally { running.delete(id); }
  }
  bb.events.on("thread.active", ({ thread }) => {
    const id = thread.id;
    const generation = ++counter;
    live.delete(id);
    active.set(id, generation);
    if (!thread.parentThreadId) void short(id, generation).catch(() => { });
    void allowed(id, "stop").then(ok => ok && kv.set(prefix + id, Date.now())).catch(() => { });
  });
  for (const name of ["thread.failed", "thread.idle"] as const) bb.events.on(name, ({ thread }) => {
    active.delete(thread.id);
    live.delete(thread.id);
  });
  bb.background.schedule("reflex-stops", "* * * * *", async () => {
    for (const key of await kv.list(prefix)) {
      const id = key.slice(prefix.length);
      try {
        if (active.has(id)) continue;
        const thread = await threads.get({ threadId: id });
        if (!["idle", "error"].includes(thread.status)) continue;
        const before = await kv.get(key);
        await stopped(id);
        if (!active.has(id) && before === await kv.get(key)) await kv.delete(key);
      } catch { /* retry on the next tick */ }
    }
  });
  return {
    guard, allowed, record,
    async switches(name?: string, state?: string) {
      if (name || state) {
        if (!name || !["short", "picture", "stop"].includes(name) || !["on", "off"].includes(state ?? "")) throw Error("Use --name short|picture|stop --state on|off");
        await kv.set(settings + name, state === "on");
      }
      return { short: await enabled("short"), picture: await enabled("picture"), stop: await enabled("stop") };
    },
    score: (days: number) => score(bb, deps.access, days),
  };
}
