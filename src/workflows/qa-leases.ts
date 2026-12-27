import { PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { sweepLocalPrograms } from "./qa-programs";
import type { TeamStore } from "../team/team-store";

const prefix = "qa-lease:";
const hiddenPrefix = "qa-hidden-role:";
const lease = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("thread"), id: z.string(), expiresAt: z.number(), completed: z.boolean() }),
  z.object({ kind: z.literal("role"), name: z.string(), createdAt: z.number(), expiresAt: z.number() }),
]);

export function parseQaTtl(value: string): number {
  const match = /^(\d+)(m|h|d)$/.exec(value);
  if (!match) throw new PluginCliError("Use a QA lease such as 30m, 2h, or 1d.");
  const unit = match[2] === "m" ? 60_000 : match[2] === "h" ? 3_600_000 : 86_400_000;
  const ms = Number(match[1]) * unit;
  if (!Number.isSafeInteger(ms) || ms < 60_000 || ms > 30 * 86_400_000) throw new PluginCliError("QA leases must last between 1 minute and 30 days.");
  return ms;
}

export function createQaLeases(bb: BbPluginApi, team: TeamStore) {
  const kv = bb.storage.kv;
  let scanning = false;
  let cleanup: Promise<void> | undefined;
  function sweepPrograms() {
    return cleanup ??= sweepLocalPrograms(message => bb.log.info(message))
      .catch(() => bb.log.warn("QA cleanup: process inspection unavailable"))
      .finally(() => { cleanup = undefined; });
  }
  bb.events.on("thread.failed", () => { void sweepPrograms(); });
  const recentIdle = new Map<string, number>();
  const archived = new Map<string, Promise<boolean>>();
  function isArchived(id: string) {
    const existing = archived.get(id);
    if (existing) return existing;
    const lookup = bb.sdk.threads.get({ threadId: id })
      .then(thread => Boolean(thread.archivedAt || thread.deletedAt))
      .catch(error => {
        if (archived.get(id) === lookup) archived.delete(id);
        throw error;
      });
    archived.set(id, lookup);
    return lookup;
  }
  for (const event of ["thread.unarchived", "thread.archived", "thread.deleted", "thread.created"] as const) {
    bb.events.on(event, ({ thread }) => {
      if (archived.delete(thread.id)) bb.rpc.experimental_invalidate(["team-roles"]);
    });
  }
  async function scanLeases() {
    if (scanning) return;
    scanning = true;
    archived.clear();
    try {
      for (const key of await kv.list(prefix)) {
        try {
          const parsed = lease.safeParse(await kv.get(key));
          if (!parsed.success) continue;
          const item = parsed.data;
          if (item.kind === "role") {
            if (Date.now() < item.expiresAt) continue;
            const role = await team.findRole(item.name);
            if (!role || role.createdAt !== item.createdAt) { await kv.delete(key); continue; }
            const members = await team.members(role.name);
            if (!(await Promise.all(members.map(({ id }) => isArchived(id)))).every(Boolean)) continue;
            await kv.set(hiddenPrefix + role.name.toLocaleLowerCase(), role.createdAt);
            await kv.delete(key);
            bb.rpc.experimental_invalidate(["team-roles"]);
            continue;
          }
          if (!item.completed && Date.now() < item.expiresAt) continue;
          const thread = await bb.sdk.threads.get({ threadId: item.id });
          if (thread.archivedAt || thread.deletedAt) { await kv.delete(key); continue; }
          if (thread.status !== "idle" || thread.queuedMessageCount !== 0) continue;
          const interactions = await bb.sdk.threads.interactions.list({ threadId: item.id });
          if (interactions.some((interaction) => interaction.status === "pending")) continue;
          const descendants = await bb.sdk.threads.experimental_listDescendants({ threadIds: [item.id], includeHidden: true });
          if (!descendants.threads.some((row) => row.threadId === item.id && row.descendantIds.length === 0)) continue;
          const latest = await bb.sdk.threads.get({ threadId: item.id });
          if (latest.status !== "idle" || latest.queuedMessageCount !== 0 || latest.archivedAt || latest.deletedAt) continue;
          await bb.sdk.threads.archive({ threadId: item.id });
          await kv.delete(key);
        } catch (error) {
          bb.log.warn(`QA lease ${key}: ${String(error)}`);
        }
      }
    } finally { scanning = false; }
  }
  bb.events.on("thread.idle", ({ thread }) => {
    void sweepPrograms();
    const now = Date.now();
    for (const [id, at] of recentIdle) if (now - at > 300_000) recentIdle.delete(id);
    if (recentIdle.size >= 1000) recentIdle.delete(recentIdle.keys().next().value!);
    recentIdle.set(thread.id, now);
    void (async () => {
      const key =
        `${prefix}thread:${thread.id}`;
      const parsed = lease.safeParse(await kv.get(key));
      if (parsed.success && parsed.data.kind === "thread") {
        await kv.set(key, { ...parsed.data, completed: true });
        await scanLeases();
      }
    })().catch((error: unknown) => bb.log.warn(`QA lease completion: ${String(error)}`));
  });
  async function scan() {
    await Promise.all([scanLeases(), sweepPrograms()]);
  }
  bb.background.schedule("qa-leases", "* * * * *", scan);
  return {
    async thread(id: string, ttl: number, startedAt: number) {
      const key =
        `${prefix}thread:${id}`;
      await kv.set(key, { kind: "thread", id, expiresAt: Date.now() + ttl, completed: false });
      if ((recentIdle.get(id) ?? 0) >= startedAt) {
        const saved = lease.safeParse(await kv.get(key));
        if (saved.success && saved.data.kind === "thread") await kv.set(key, { ...saved.data, completed: true });
        await scanLeases();
      }
    },
    sweep: scan,
    async role(name: string, createdAt: number, ttl: number) { await kv.set(`${prefix}role:${name.toLocaleLowerCase()}`, { kind: "role", name, createdAt, expiresAt: Date.now() + ttl }); },
    async visibleRoles<T extends { name: string; createdAt: number }>(roles: T[]): Promise<T[]> {
      const hiddenFlags = await Promise.all(roles.map(async (role) => (await kv.get(hiddenPrefix + role.name.toLocaleLowerCase())) === role.createdAt));
      const hidden = roles.filter((_, i) => hiddenFlags[i]);
      if (hidden.length === 0) return roles;
      // One placement read covers every hidden role; reading it per role stalled the server on each listRoles.
      const owned = await team.membersOf(hidden.map((role) => role.name)).catch(() => null);
      if (owned === null) return roles;
      const keepHidden = await Promise.all(hidden.map(async (_, i) => {
        try {
          for (const { id } of owned[i]) {
            if (!await isArchived(id)) return false;
          }
          return true;
        } catch { return false; }
      }));
      const gone = new Set(hidden.filter((_, i) => keepHidden[i]).map((role) => role.name));
      return roles.filter((role) => !gone.has(role.name));
    },
    async restore(name: string) {
      const role = await team.requireRole(name);
      await kv.delete(hiddenPrefix + role.name.toLocaleLowerCase());
      await kv.delete(`${prefix}role:${role.name.toLocaleLowerCase()}`);
      bb.rpc.experimental_invalidate(["team-roles"]);
      return role;
    },
  };
}
