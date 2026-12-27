import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { existingThread } from "../chat/chat-menu";
import { latestRoleSegment } from "../bots/role-switch";
import type { TeamStore } from "./team-store";

/**
 * Server half of Simple mode's lineage rules (EDGE-CASES.md A5, A5b, B1, C2,
 * H6): remember every child's parent so bb releasing a child on archive
 * doesn't drop it from its agent, freeze an archived thread's role, purge a
 * deleted thread, and keep one effective Chief that every surface shares.
 */

const THREAD_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const AUTO_CHIEF = "chief:auto";

interface ThreadDto {
  id: string;
  parentThreadId?: string | null;
  archivedAt?: number | null;
  deletedAt?: number | null;
  visibility?: string;
  updatedAt?: number;
}

const eligible = (thread: ThreadDto | null | undefined): thread is ThreadDto =>
  !!thread && thread.archivedAt == null && thread.deletedAt == null && thread.visibility !== "hidden";

export function createChiefResolver(bb: BbPluginApi, deps: {
  team: TeamStore;
  chosenChief: () => Promise<string>;
  parentIds: () => Promise<string[]>;
}) {
  async function lookup(threadId: string): Promise<ThreadDto | null | "unknown"> {
    try {
      return (await existingThread(bb, threadId)) as unknown as ThreadDto | null;
    } catch {
      // Only a confirmed missing thread is "gone"; anything else is unknown and never replaces the Chief.
      return "unknown";
    }
  }

  // Settings edits and automatic replacements both pass through here before
  // placements can see the new Chief. Serialize concurrent reads so a second
  // lookup can't publish the change while the first is still recording it.
  let current: string | null | undefined;
  let pending = Promise.resolve();
  async function select(id: string | null) {
    const update = pending.then(async () => {
      if (current !== undefined && current !== id) await deps.team.changingChief(current, id);
      current = id;
    });
    pending = update.catch(() => undefined);
    await update;
    return id;
  }

  /**
   * The Chief: the thread chosen in settings while it is active and visible;
   * else the Chief we picked last time while it still qualifies; else the most
   * recently updated active parent thread with no role (inherited roles count),
   * remembered so the seat doesn't move every time another coordinator is busy.
   */
  return async function chiefThreadId(): Promise<string | null> {
    const kv = bb.storage.kv;
    const chosen = (await deps.chosenChief()).trim();
    if (THREAD_ID.test(chosen)) {
      const thread = await lookup(chosen);
      if (thread === "unknown" || eligible(thread)) return select(chosen);
    }
    const ids = (await deps.parentIds()).filter((id) => THREAD_ID.test(id)).slice(0, 200);
    const rememberedRaw = await kv.get<string>(AUTO_CHIEF);
    const remembered = rememberedRaw && THREAD_ID.test(rememberedRaw)
      ? await latestRoleSegment(kv, rememberedRaw)
      : rememberedRaw;
    if (remembered && ids.includes(remembered)) {
      const thread = await lookup(remembered);
      if (thread === "unknown" || eligible(thread)) {
        await select(remembered);
        if (remembered !== rememberedRaw) await kv.set(AUTO_CHIEF, remembered);
        return remembered;
      }
    }
    if (ids.length === 0) return select(null);
    let candidates: ThreadDto[];
    try {
      candidates = (await bb.sdk.threads.list({ threadIds: ids, limit: 200 })) as unknown as ThreadDto[];
    } catch {
      return remembered && ids.includes(remembered) ? select(remembered) : null;
    }
    const { map } = await deps.team.placements(null, candidates);
    const pick = candidates
      .filter((thread) => ids.includes(thread.id) && eligible(thread) && map.get(thread.id)?.kind !== "agent")
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.id.localeCompare(b.id))[0];
    if (!pick) return select(null);
    await select(pick.id);
    if (pick.id !== rememberedRaw) await kv.set(AUTO_CHIEF, pick.id);
    return pick.id;
  };
}

export function registerLineage(bb: BbPluginApi, { team }: { team: TeamStore }) {
  const chiefMayChange = () => bb.rpc.experimental_invalidate(["simple-mode"]);
  const safely = async (label: string, work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      bb.log.warn(`Simple mode lineage: ${label} failed: ${String(error)}`);
    }
  };

  bb.events.on("thread.created", ({ thread }) => {
    const dto = thread as unknown as ThreadDto;
    return safely("remember parent", () => team.rememberParent(dto.id, dto.parentThreadId ?? null));
  });
  bb.events.on("experimental_thread.parentChanged", ({ thread, previousParentThreadId }) => {
    const dto = thread as unknown as ThreadDto;
    // Only the moved thread gets an event; its subtree keeps its own edges.
    return safely("move parent", () => team.rememberParent(dto.id, dto.parentThreadId ?? previousParentThreadId ?? null));
  });
  bb.events.on("thread.archived", ({ thread }) => {
    const dto = thread as unknown as ThreadDto;
    chiefMayChange();
    return safely("freeze role", async () => {
      await team.rememberParent(dto.id, dto.parentThreadId ?? null);
      await team.freeze(dto.id);
    });
  });
  bb.events.on("thread.unarchived", ({ thread }) => {
    const dto = thread as unknown as ThreadDto;
    chiefMayChange();
    return safely("unfreeze role", () => team.unfreeze(dto.id));
  });
  bb.events.on("thread.deleted", ({ thread }) => {
    const dto = thread as unknown as ThreadDto;
    chiefMayChange();
    return safely("forget thread", () => team.forget(dto.id));
  });
}
