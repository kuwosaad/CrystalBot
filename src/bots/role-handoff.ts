import type { BbPluginApi } from "@get-bb/plugin-sdk";

// A review can finish while its parent changes provider. Resolve its destination
// only after the switch commits or rolls back, including a second switch.
const turns = new WeakMap<BbPluginApi, Map<string, Promise<void>>>();

export async function withRoleHandoff<T>(bb: BbPluginApi, rootId: string, work: () => Promise<T>): Promise<T> {
  const pending = turns.get(bb) ?? new Map<string, Promise<void>>();
  turns.set(bb, pending);
  const previous = pending.get(rootId);
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  pending.set(rootId, current);
  await previous;
  try { return await work(); }
  finally {
    release();
    if (pending.get(rootId) === current) pending.delete(rootId);
  }
}

// Native dispatch and batch registration can race with the async spawn.
const moving = new WeakMap<BbPluginApi["storage"]["kv"], Set<string>>();
export function movingRoles(kv: BbPluginApi["storage"]["kv"]) {
  let ids = moving.get(kv);
  if (!ids) { ids = new Set(); moving.set(kv, ids); }
  return ids;
}
