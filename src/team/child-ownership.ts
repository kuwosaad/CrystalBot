import { movingRoles } from "../bots/role-handoff";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

/** A normal rollback would orphan helpers that still belong to the successor. */
export class RetainSuccessor extends Error {}

/** Move live direct children before the successor becomes the owner. */
export async function transferChildOwnership(
  bb: BbPluginApi,
  oldId: string,
  newId: string,
  commit: () => Promise<void>,
): Promise<void> {
  const children: string[] = [];
  for (let offset = 0; ; offset += 200) {
    const page = await bb.sdk.threads.list({ parentThreadId: oldId, includeHidden: true, archived: false, limit: 200, offset });
    children.push(...page.filter((child) => !child.archivedAt && child.id !== newId).map((child) => child.id));
    if (page.length < 200) break;
  }
  const moved: string[] = [];
  try {
    for (const id of children) {
      const child = await bb.sdk.threads.get({ threadId: id });
      if (child.parentThreadId !== oldId || child.archivedAt || child.deletedAt) continue;
      if (movingRoles(bb.storage.kv).has(id)) throw new Error("A helper is switching providers. Retry when it finishes.");
      moved.push(id);
      await bb.sdk.threads.update({ threadId: id, parentThreadId: newId });
    }
    await commit();
  } catch (error) {
    if (!moved.length) throw error;
    // Do not move children back onto an archived or unavailable predecessor.
    const source = await bb.sdk.threads.get({ threadId: oldId }).catch(() => null);
    if (source && !source.archivedAt && !source.deletedAt) {
      const results = await Promise.allSettled(moved.map(async (id) => {
        const child = await bb.sdk.threads.get({ threadId: id });
        if (child.parentThreadId === newId) await bb.sdk.threads.update({ threadId: id, parentThreadId: oldId });
      }));
      if (results.every((result) => result.status === "fulfilled")) throw error;
    }

    // The retained chain holds automatic messages to oldId. Move back any
    // restored helpers and include those a failed forward pass never reached.
    const owners = await Promise.all(children.map(async (id) => {
      const read = () => bb.sdk.threads.get({ threadId: id }).catch(() => null);
      let child = await read();
      if (child?.parentThreadId === oldId && !child.archivedAt && !child.deletedAt && !movingRoles(bb.storage.kv).has(id)) {
        // The update may have succeeded even if its reply was lost.
        await bb.sdk.threads.update({ threadId: id, parentThreadId: newId }).catch(() => undefined);
        child = await read();
      }
      return child?.parentThreadId === newId;
    }));
    const confirmed = children.filter((_, i) => owners[i]);
    const unresolved = children.filter((_, i) => !owners[i]);
    throw new RetainSuccessor([
      `Ownership transfer failed. Helpers confirmed with the successor: ${confirmed.join(", ") || "none"}.`,
      ...(unresolved.length ? [`Unresolved helpers: ${unresolved.join(", ")}.`] : []),
      String(error),
    ].join(" "));
  }
}
