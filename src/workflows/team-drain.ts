import type { MessageDispatchHookContext } from "@get-bb/plugin-sdk";

const pollMs = 1000;
const key = "drain:until";
export interface DrainDeps {
  kv: { set(key: string, value: number): Promise<unknown>; delete(key: string): Promise<unknown> };
  callerThreadId(): string | null;
  listChats(signal: AbortSignal): Promise<readonly { id: string; status: string; hasPendingInteraction?: boolean; managed: boolean }[]>;
}
type Origin = Pick<MessageDispatchHookContext, "initiator" | "origin" | "originPluginId">;
type Dispatch = Origin & { queuedMessages?: readonly Origin[] };
const pluginSend = (row: Origin) => row.initiator !== "user" && row.initiator !== "mixed" &&
  (row.origin === "plugin" || (!!row.originPluginId && row.originPluginId !== "mixed"));
export function createTeamDrain({ kv, listChats, callerThreadId }: DrainDeps) {
  let active: AbortController | undefined, until = 0, disposed = false;
  let cleanup: Promise<void> | undefined;

  function dispatch(context: Dispatch) {
    // A grouped attempt has a single decision. Never hold a mixed human batch.
    const hold = context.queuedMessages?.length ? context.queuedMessages.every(pluginSend) : pluginSend(context);
    const now = Date.now();
    if (disposed || !active || now >= until || !hold) return { action: "proceed" as const };
    return { action: "wait" as const, reason: "Waiting for team chats to finish.", recheckAt: Math.min(until, now + pollMs) };
  }

  async function drain(timeout = "15s") {
    if (disposed || active) throw Error("Drain is disposed or already running.");
    const match = /^([1-9]\d*)([ms])$/.exec(timeout);
    const ms = match && Number(match[1]) * (match[2] === "m" ? 60000 : 1000);
    if (!ms || ms > 2_147_483_647) throw Error("Use a positive timeout such as 15s.");
    // Capture the authenticated caller once. Its own turn waits for this command.
    const caller = callerThreadId();
    const controller = active = new AbortController();
    const signal = controller.signal;
    until = Date.now() + ms;
    let busy: string[] = [];
    const timer = setTimeout(() => controller.abort(), ms);
    const stopped = new Promise<null>(resolve => signal.addEventListener("abort", () => resolve(null), { once: true }));
    async function poll() {
      try {
        await kv.set(key, until);
        while (!signal.aborted && Date.now() < until) {
          const chats = await Promise.race([listChats(signal), stopped]);
          if (!chats) break;
          busy = chats.filter(c => c.managed && !c.hasPendingInteraction && c.id !== caller && (c.status === "starting" || c.status === "active"))
            .map(c => c.id);
          if (!busy.length && !signal.aborted && Date.now() < until) return { status: "ready" as const, busy };
          let wake: ReturnType<typeof setTimeout>;
          const delay = new Promise<void>(resolve => { wake = setTimeout(resolve, pollMs); });
          await Promise.race([delay, stopped]);
          clearTimeout(wake!);
        }
      } catch (error) {
        if (!signal.aborted) throw error;
      }
      return { status: disposed ? "disposed" as const : "timeout" as const, busy };
    }
    const result = poll();
    cleanup = result.then(clear, clear);
    async function clear() {
      clearTimeout(timer);
      until = 0;
      try { await kv.delete(key); } finally { active = undefined; }
    }
    try { return await result; } finally { await cleanup; }
  }
  async function dispose() {
    disposed = true;
    active?.abort();
    if (active) await cleanup;
    else await kv.delete(key);
  }
  return { drain, dispatch, dispose };
}
