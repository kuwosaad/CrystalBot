import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { botLookSchema, CHIEF_LOOK_KEY, DEFAULT_CHIEF_COLORS } from "../bots/bot-look";
import { CHIEF_COLOR_KEY } from "../bots/role-color";
import { COORDINATOR } from "../team/team-store";
import type { RoleRecord } from "../team/team";

/**
 * One-time move of the Chief onto a normal role row. Pure over the plugin KV:
 * idempotent, deletes nothing it did not create, and writes nothing in dry-run.
 * Old keys (`simpleModeChief`, `chief:history`, `chief:look`, `chief:color`,
 * `chief-profile`) stay and are mirrored for one release, so `rollback()` plus
 * the older build gives back exactly what was there. Chats are never edited
 * or archived.
 */

type Kv = Pick<BbPluginApi["storage"]["kv"], "get" | "set" | "delete">;
type LiveThread = { providerId: string | null; model?: string | null; archivedAt: number | null; deletedAt: number | null };

export const MIGRATION_MARK = "coordinator-migration:v1";
/** saved questions the migration moved, by the earlier Chief chat they came from. */
export const MIGRATION_QUESTIONS = "coordinator-migration:questions";
const CHAIN = "role-conversation:";
const SEGMENT = "role-conversation-segment:";
const ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Moves exactly these open saved questions between chats.
 * Both calls must be idempotent: moving a row that is already there changes nothing.
 */
export interface QuestionMover {
  openIds(threadId: string): string[];
  /** Returns the ids it moved. */
  move(ids: readonly string[], to: string): string[];
  /** The ids still waiting for an answer (open or being sent) on some chat other than this one. */
  elsewhere(ids: readonly string[], threadId: string): string[];
}

/** Undo can't put every question back. Nothing else was undone, and the run can be repeated. */
export class MigrationUndoBlocked extends Error {}

type Mark = { at: number; rootId: string; pinnedChief: string; created: string[]; state: "applying" | "done" | "undoing" };

export type MigrationPlan =
  | { status: "already-migrated" | "no-pinned-chief"; writes: [] }
  | { status: "interrupted"; stage: "apply" | "undo"; writes: [] }
  | { status: "planned"; writes: [string, unknown][]; rootId: string; segments: { threadId: string; providerId: string; model: string | null }[]; note?: string };

export async function planCoordinatorMigration(kv: Kv, { pinnedChief, liveThread, now }: {
  pinnedChief: string;
  liveThread: (id: string) => Promise<LiveThread | null>;
  now: number;
}): Promise<MigrationPlan> {
  const mark = await kv.get<Partial<Mark>>(MIGRATION_MARK);
  // "applying" or "undoing" means a run stopped halfway; undo (again) finishes it cleanly.
  if (mark) {
    if (mark.state === "applying" || mark.state === "undoing") return { status: "interrupted", stage: mark.state === "applying" ? "apply" : "undo", writes: [] };
    return { status: "already-migrated", writes: [] };
  }
  if (!ID.test(pinnedChief)) return { status: "no-pinned-chief", writes: [] };
  const live = await liveThread(pinnedChief);
  if (!live || live.archivedAt !== null || live.deletedAt !== null) throw new Error("The pinned Chief isn't an active chat. Nothing was changed.");
  if (await kv.get("role:chief")) throw new Error("role:chief already exists. Nothing was changed.");
  if (await kv.get(COORDINATOR) || await kv.get(MIGRATION_QUESTIONS)) throw new Error("A Chief bot record already exists. Nothing was changed.");
  const look = botLookSchema.partial().safeParse(await kv.get(CHIEF_LOOK_KEY)).data ?? {};
  const profile = await kv.get<{ displayName?: string; description?: string }>("chief-profile") ?? {};
  const color = await kv.get<string>(CHIEF_COLOR_KEY);
  const role = (home: string): Omit<RoleRecord, "isCoordinator"> => ({
    name: "Chief",
    ...(profile.displayName && profile.displayName !== "Chief" ? { displayName: profile.displayName } : {}),
    description: profile.description ?? "",
    eyes: look.eyes ?? null,
    ...(look.shape === undefined ? {} : { shape: look.shape }),
    eyeColor: look.eyeColor === undefined ? DEFAULT_CHIEF_COLORS.eyeColor : look.eyeColor,
    color: typeof color === "string" ? color : DEFAULT_CHIEF_COLORS.color,
    home,
    createdAt: 0, // sorts first, and makes the write repeatable
  });
  const finish = (writes: [string, unknown][], rootId: string, segments: { threadId: string; providerId: string; model: string | null }[], note?: string): MigrationPlan => {
    writes.push([COORDINATOR, "Chief"]);
    writes.push(["role:chief", role(rootId)]);
    return { status: "planned", writes, rootId, segments, ...(note ? { note } : {}) };
  };

  // This build refuses to switch the Chief before the migration, and undo removes its own links, so
  // a linked chat here was made some other way. Adopting it would split the Chief's history.
  if (await kv.get(SEGMENT + pinnedChief) != null || await kv.get(CHAIN + pinnedChief) != null) {
    throw new Error("The current Chief already has a linked chat, so its older chats can't be joined to it. Nothing was changed.");
  }

  // chief:history is the real chain. chief:prev:* also holds test Chiefs and a loop, so it is never read.
  const history = await kv.get<{ threadId?: unknown; providerId?: unknown; model?: unknown }[]>("chief:history");
  const segments: { threadId: string; providerId: string; model: string | null }[] = [];
  for (const entry of Array.isArray(history) ? history : []) {
    const id = typeof entry?.threadId === "string" ? entry.threadId : "";
    if (!ID.test(id) || id === pinnedChief || segments.some((segment) => segment.threadId === id)) continue;
    if (await kv.get(SEGMENT + id) || await kv.get(CHAIN + id)) continue;
    const thread = await liveThread(id);
    if (!thread || thread.deletedAt !== null) continue;
    const providerId = typeof entry.providerId === "string" ? entry.providerId : thread.providerId;
    if (!providerId) continue;
    segments.push({ threadId: id, providerId, model: typeof entry.model === "string" ? entry.model : null });
  }
  if (!live.providerId) throw new Error("Couldn't read the pinned Chief's provider. Nothing was changed.");
  segments.push({ threadId: pinnedChief, providerId: live.providerId, model: live.model ?? null });
  const rootId = segments[0]!.threadId;
  const writes: [string, unknown][] = [];
  if (segments.length > 1) {
    for (const segment of segments.slice(1)) writes.push([SEGMENT + segment.threadId, rootId]);
    writes.push([CHAIN + rootId, { rootId, segments }]);
  }
  return finish(writes, rootId, segments);
}

/**
 * Crash-safe: the mark (with the full list of keys it will create) is written first, so a stop
 * at any point leaves something `rollback` can undo exactly. Questions are journaled before
 * they move, by id, so undo returns exactly those rows. The mark says "done" only at the end.
 */
export async function applyCoordinatorMigration(kv: Kv, plan: MigrationPlan, questions?: QuestionMover, now = Date.now()): Promise<number | undefined> {
  if (plan.status !== "planned") return;
  const pinnedChief = plan.segments.at(-1)?.threadId;
  const mark: Mark = { at: now, rootId: plan.rootId, pinnedChief: pinnedChief ?? "", created: [...plan.writes.map(([key]) => key), MIGRATION_QUESTIONS], state: "applying" };
  await kv.set(MIGRATION_MARK, mark);
  try {
    for (const [key, value] of plan.writes) await kv.set(key, value);
    // Answers to questions asked in earlier Chief chats go to the Chief that is working.
    const journal: Record<string, string[]> = {};
    let moved = 0;
    if (questions && pinnedChief) {
      for (const { threadId } of plan.segments.slice(0, -1)) {
        const ids = questions.openIds(threadId);
        if (!ids.length) continue;
        journal[threadId] = ids;
        await kv.set(MIGRATION_QUESTIONS, journal);
        // A key the current Chief already uses stays on the old chat; undo then finds it in place.
        moved += questions.move(ids, pinnedChief).length;
      }
    }
    await kv.set(MIGRATION_MARK, { ...mark, state: "done" });
    return moved;
  } catch (error) {
    // Best effort; if this fails too, the mark stays and `rollback` can finish later.
    await rollbackCoordinatorMigration(kv, questions).catch(() => undefined);
    throw error;
  }
}

/**
 * Puts moved questions back, then removes the keys the migration created and every link of the
 * Chief's chain, including chats added by later switches (those are mirrored in `chief:history`,
 * so applying again rebuilds the same chain). The mark says "undoing" first and goes last, so a
 * stop at any point is reported and the undo can simply run again.
 */
export async function rollbackCoordinatorMigration(kv: Kv, questions?: QuestionMover): Promise<boolean> {
  const mark = await kv.get<Partial<Mark>>(MIGRATION_MARK);
  if (!mark) return false;
  const moved = await kv.get<Record<string, unknown>>(MIGRATION_QUESTIONS);
  if (moved && Object.keys(moved).length && !questions) throw new Error("Moved questions can't be returned here. Nothing was undone.");
  if (mark.state !== "undoing") await kv.set(MIGRATION_MARK, { ...mark, state: "undoing" });
  const stuck: Record<string, string[]> = {};
  for (const [from, value] of Object.entries(moved ?? {})) {
    const ids = Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
    questions!.move(ids, from);
    // Answered rows are done wherever they are. Anything still waiting elsewhere must not be dropped.
    const left = questions!.elsewhere(ids, from);
    if (left.length) stuck[from] = left;
  }
  const count = Object.values(stuck).flat().length;
  if (count) {
    await kv.set(MIGRATION_QUESTIONS, stuck);
    const one = count === 1;
    throw new MigrationUndoBlocked(`${count} saved question${one ? "" : "s"} couldn't go back to the old Chief chat: ${one ? "it is" : "they are"} being answered, or that chat has since used the same key. ${one ? "It stays" : "They stay"} with the current Chief; answer ${one ? "it" : "them"} there, then run the undo again. Nothing else was undone.`);
  }
  const rootId = mark.rootId;
  if (typeof rootId === "string") {
    const chain = await kv.get<{ segments?: { threadId?: unknown }[] }>(CHAIN + rootId);
    for (const segment of chain?.segments ?? []) {
      if (typeof segment?.threadId === "string" && segment.threadId !== rootId && await kv.get(SEGMENT + segment.threadId) === rootId) await kv.delete(SEGMENT + segment.threadId);
    }
    if (chain) await kv.delete(CHAIN + rootId);
  }
  const created = Array.isArray(mark.created) ? mark.created.filter((key): key is string => typeof key === "string") : [];
  for (const key of [...created].reverse()) await kv.delete(key);
  await kv.delete(MIGRATION_MARK);
  return true;
}

type HistoryEntry = { threadId: string; title: string; providerId: string | null; model: string | null; startedAt: number; endedAt: number | null };
/**
 * Mirrors a Chief switch into the old `chief:history` list, exactly as the older build wrote it,
 * so the older build and a later re-apply both see every Chief chat.
 */
export async function mirrorChiefHistory(kv: Kv, previous: { threadId: string; title: string; providerId: string | null; model: string | null }, next: { threadId: string; title: string; providerId: string | null; model: string | null }, now: number) {
  const value = await kv.get<unknown>("chief:history");
  const entries = (Array.isArray(value) ? value : []) as HistoryEntry[];
  const kept = entries.filter((entry) => entry?.threadId !== next.threadId && entry?.threadId !== previous.threadId);
  const old = entries.find((entry) => entry?.threadId === previous.threadId);
  kept.push({ ...(old ?? { ...previous, startedAt: 0 }), title: previous.title || "Chief", endedAt: now });
  kept.push({ ...next, title: next.title || "Chief", startedAt: now, endedAt: null });
  await kv.set("chief:history", kept.slice(-50));
}
