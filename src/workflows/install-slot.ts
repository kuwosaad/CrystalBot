import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const thread = z.string().min(1);
const slot = z.object({ owner: thread.nullable(), queue: z.array(thread), notify: z.boolean().optional() });
type State = z.infer<typeof slot>;

/** Cooperative install queue. Holding this slot does not authorize an install. */
export function createInstallSlot(deps: {
  storage: { get<T>(key: string): Promise<T | null | undefined>; set(key: string, value: unknown): Promise<void> };
  threadState: (id: string) => Promise<"live" | "stale">;
  notify?: (id: string) => Promise<void>;
}) {
  const key = "install-slot:v1";
  let tail: Promise<unknown> = Promise.resolve();
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const result = tail.then(work, work);
    tail = result.catch(() => {});
    return result;
  }
  async function load(): Promise<State> {
    const raw = await deps.storage.get<unknown>(key);
    return raw == null ? { owner: null, queue: [] } : slot.parse(raw);
  }
  async function promote(state: State) {
    while (!state.owner && state.queue.length) {
      const next = state.queue.shift()!;
      if (await deps.threadState(next) === "live") {
        state.owner = next;
        state.notify = true;
      }
    }
  }
  async function mutate(action: (state: State) => void) {
    return serial(async () => {
      const state = await load();
      const before = JSON.stringify(state);
      if (state.owner && await deps.threadState(state.owner) === "stale") {
        state.owner = null;
        state.notify = false;
      }
      await promote(state);
      action(state);
      await promote(state);
      if (JSON.stringify(state) !== before) await deps.storage.set(key, state);
      if (state.owner && state.notify && deps.notify) {
        // Ownership already changed. Leave the pending flag for the recovery scan on failure.
        try { await deps.notify(state.owner); }
        catch { return { owner: state.owner, queue: state.queue }; }
        state.notify = false;
        await deps.storage.set(key, state);
      }
      return { owner: state.owner, queue: state.queue };
    });
  }
  return {
    tryAcquire: (id: string) => mutate((state) => {
      if (!state.owner) state.owner = id;
    }),
    acquire: (id: string) => mutate((state) => {
      if (!state.owner) state.owner = id;
      else if (state.owner !== id && !state.queue.includes(id)) state.queue.push(id);
    }),
    release: (id: string) => mutate((state) => {
      if (state.owner !== id) throw new Error("Only the install slot owner can release it.");
      state.owner = null; state.notify = false;
    }),
    status: () => mutate(() => {}),
  };
}

export function teamInstallSlot(bb: BbPluginApi) {
  return createInstallSlot({
    storage: bb.storage.kv,
    threadState: async (id) => {
      if (id.startsWith("landing:")) return "live"; // recovered from the landing journal
      const thread = await bb.sdk.threads.get({ threadId: id });
      return thread.archivedAt || thread.deletedAt || thread.status === "error" ? "stale" : "live";
    },
    notify: async (id) => {
      await bb.sdk.threads.send({ threadId: id, mode: "steer-if-supported", input: [{
        type: "text", visibility: "agent-only", mentions: [],
        text: "Install handoff. Confirm ownership with `bb team install-slot status --json` and recheck authorization and drift. Skip duplicate handoffs. Release with `bb team install-slot release` when finished, including on failure.",
      }] });
    },
  });
}
