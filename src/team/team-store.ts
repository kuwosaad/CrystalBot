import { isThreadNotFound } from "../chat/chat-menu";
import { indexChiefChats, type ChiefChats } from "../chief/chief-chats";
import { roleChainIds } from "../bots/role-switch";
import { randomUUID } from "node:crypto";
import { botLookSchema, CHIEF_LOOK_KEY, DEFAULT_CHIEF_COLORS } from "../bots/bot-look";
import { CHIEF_COLOR_KEY } from "../bots/role-color";
import type { BotProfile } from "../bots/bot-profile-contract";
import { EYE_COLOR_PATTERN } from "../appearance/eye-colors";
import { learningKey } from "../memory/learning-store";
import { TITAN_BOT_ON_SINCE_PREFIX, titanBotOnSinceKey } from "../memory/titan-bot-switch";
import { CHAT_STEPS_PREFIX, chatStepsKey } from "../chat/bot-steps";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  starterRoles,
  isUntouchedStarter,
  ROLE_COLOR_PATTERN,
  ROLE_DESCRIPTION_MAX,
  ROLE_EYES,
  ROLE_SHAPES,
  type RoleShape,
  TEAM_NAME_MAX,
  agentNameFor,
  roleIdentity,
  type RoleEyes,
  type RoleExecution,
  type RoleRecord,
  type RoleTaskRecord,
} from "./team";
import { summarize } from "./parent-board";
import { resolvePlacements, type Lineage, type Placement } from "./team-lineage";

/**
 * Roles and thread assignments, shared by the sidebar's RPC calls and the
 * `bb team` CLI so both always agree. Storage:
 *   role:<lowercase name>  → RoleRecord
 *   roles:seeded           → true once the four default roles were written
 *   team-name:<threadId>   → the role name a thread belongs to
 *   role-task:<threadId>   → RoleTaskRecord for a chat started as an explicit task
 * A role's main chat is RoleRecord.home, so rename carries it and delete removes it.
 */

const ROLE_PREFIX = "role:";
// Lineage (EDGE-CASES.md A5–A7): remembered parents, "Not on team" marks,
// and the role an archived thread had when it was archived.
const EDGE_PREFIX = "edge:";
const OPTOUT_PREFIX = "optout:";
const FROZEN_PREFIX = "frozen:";
const TEAM_PREFIX = "team-name:";
const TASK_PREFIX = "role-task:";
// Older builds strictly validate every role-task record on rollback.
const TASK_SOURCE_PREFIX = "role-task-source:";
type BotChange = { at: number; spawned: boolean };
const ASSIGNMENT_PREFIX = "bot-assignment:";
type Assignment = { caller: string; from: string; to: string; action: "Assigned" | "Called" };
type TaskSource = "team" | "user";
const SEEDED = "roles:seeded";
/** The coordinator's routing name. Its role row is a normal role with a derived isCoordinator flag. */
export const COORDINATOR = "role-coordinator";
const THREAD_ID = /^[A-Za-z0-9_-]{1,128}$/;

export class TeamError extends Error {
  constructor(message: string, readonly code: string, readonly hint?: string) {
    super(message);
  }
}

const roleKey = (name: string) => `${ROLE_PREFIX}${name.trim().toLocaleLowerCase()}`;

export function cleanRoleName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name || name.length > TEAM_NAME_MAX) {
    throw new TeamError(`A role name needs 1–${TEAM_NAME_MAX} characters.`, "invalid_role_name");
  }
  return name;
}

/** "Chief" names the one coordinator bot; no other bot can take the name. */
function reserveCoordinatorName(name: string) {
  if (name.toLocaleLowerCase() === "chief") throw new TeamError("\"Chief\" is reserved for the Chief.", "reserved_role_name", "Use `bb team chief set <thread>` to choose the Chief's chat.");
}

function refuseCoordinator(role: RoleRecord | null, action: string) {
  if (role?.isCoordinator) throw new TeamError(`Chief can't be ${action}. Change its name, look or description instead.`, "coordinator_role");
}

function cleanDescription(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const text = raw.trim();
  if (text.length > ROLE_DESCRIPTION_MAX) throw new TeamError(`Keep the description under ${ROLE_DESCRIPTION_MAX} characters.`, "invalid_description");
  return text;
}

function cleanEyes(raw: string | null | undefined): RoleEyes | null | undefined {
  if (raw === undefined || raw === null) return raw;
  if (!(ROLE_EYES as readonly string[]).includes(raw)) {
    throw new TeamError(`Unknown eye style "${raw}".`, "invalid_eyes", `Pick one of: ${ROLE_EYES.join(", ")}.`);
  }
  return raw as RoleEyes;
}

function cleanShape(raw: string | null | undefined): RoleShape | null | undefined {
  if (raw === undefined || raw === null) return raw;
  if (!(ROLE_SHAPES as readonly string[]).includes(raw)) {
    throw new TeamError(`Unknown shape "${raw}".`, "invalid_shape", `Pick one of: ${ROLE_SHAPES.join(", ")}.`);
  }
  return raw as RoleShape;
}

function cleanEyeColor(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined || raw === null) return raw;
  if (!EYE_COLOR_PATTERN.test(raw)) throw new TeamError(`Unknown eye colour "${raw}".`, "invalid_eye_color", "Use black, white, ice-blue, mint, amber, rose, violet, red, or #rrggbb; use --eye-color auto to restore Auto.");
  return raw;
}

function cleanColor(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined || raw === null) return raw;
  if (!ROLE_COLOR_PATTERN.test(raw)) {
    throw new TeamError(`Unknown colour "${raw}".`, "invalid_color", "Use rose, copper, gold, leaf, teal, blue, violet, orchid, slate, or #rrggbb.");
  }
  return raw;
}

export function createTeamStore(
  bb: BbPluginApi,
  beforeAssign?: (threadId: string, role: RoleRecord) => Promise<void>,
  initializeSkills?: (role: RoleRecord) => Promise<void>,
  titanPrivacy?: {
    blockWhileOff: (roleName: string) => Promise<void>;
    beforePrivacyChange: (role: Pick<RoleRecord, "name" | "titanPrivate">, nextTitanPrivate: boolean) => Promise<void>;
  },
) {
  const kv = bb.storage.kv;
  const cachedValues = new Map<string, unknown>();
  const versions = new Map<string, number>();
  const originalSet = kv.set.bind(kv);
  const originalDelete = kv.delete.bind(kv);
  // Each promise is a generation. A late read cannot publish across a write.
  let snapshot: ReturnType<typeof loadInputs> | undefined;
  let namesVersion = 0;
  const bump = (key: string) => {
    if (key !== COORDINATOR && key !== SEEDED && ![ROLE_PREFIX, "role-identity:", TEAM_PREFIX, EDGE_PREFIX, OPTOUT_PREFIX, FROZEN_PREFIX].some(prefix => key.startsWith(prefix))) return;
    if (key.startsWith(TEAM_PREFIX)) namesVersion++;
    snapshot = undefined;
    versions.set(key, (versions.get(key) ?? 0) + 1);
    cachedValues.delete(key);
  };
  // Observe writes through the shared plugin KV object, including other services.
  kv.set = async (key, value) => {
    bump(key);
    try { return await originalSet(key, value); } finally { bump(key); }
  };
  kv.delete = async (key) => {
    bump(key);
    try { return await originalDelete(key); } finally { bump(key); }
  };
  async function cached<T>(key: string) {
    if (cachedValues.has(key)) return cachedValues.get(key) as T | null | undefined;
    const version = versions.get(key);
    const value = await kv.get<T>(key);
    if (version === versions.get(key)) cachedValues.set(key, value);
    return value;
  }
  async function cachedPrefix<T>(prefix: string): Promise<Record<string, T>> {
    const keys = await kv.list(prefix);
    const present = new Set(keys);
    for (const key of cachedValues.keys()) if (key.startsWith(prefix) && !present.has(key)) cachedValues.delete(key);
    const entries = await Promise.all(keys.map(async key => {
      return [key.slice(prefix.length), await cached<T>(key)] as const;
    }));
    return Object.fromEntries(entries.filter(([, value]) => value != null)) as Record<string, T>;
  }
  const changed = (...tags: string[]) => bb.rpc.experimental_invalidate(tags);
  // Rename, delete and the archive freeze read and then write role values;
  // running them one at a time keeps a late freeze from reviving a deleted role.
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work);
    queue = run.catch(() => undefined);
    return run;
  }
  let chiefLookup: () => Promise<string | null> = async () => null;
  let earlierChiefsLookup: () => Promise<readonly string[]> = async () => [];

  async function readPrefix<T>(prefix: string): Promise<Record<string, T>> {
    const keys = await kv.list(prefix);
    const entries = await Promise.all(keys.map(async (key) => [key.slice(prefix.length), await kv.get<T>(key)] as const));
    return Object.fromEntries(entries.filter((entry) => entry[1] !== undefined && entry[1] !== null)) as Record<string, T>;
  }

  // Repair once per plugin run, on the first bulk read. A persistent marker
  // would miss children created while BB was running without this plugin.
  let legacy: Promise<void> | undefined;
  async function importParents() {
    const known = new Set(await kv.list(EDGE_PREFIX));
    for (const archived of [false, true]) {
      for (let offset = 0; offset < 5000; offset += 200) {
        const page = await bb.sdk.threads.list({ hasParent: true, includeHidden: true, archived, limit: 200, offset });
        await Promise.all(page.map(({ id, parentThreadId }) => {
          const key = EDGE_PREFIX + id;
          if (!parentThreadId || known.has(key) || versions.has(key) || !THREAD_ID.test(id) || !THREAD_ID.test(parentThreadId)) return;
          return kv.set(key, parentThreadId);
        }));
        if (page.length < 200) break;
      }
    }
  }

  async function repairParents() {
    await (legacy ??= importParents().catch(error => {
      legacy = undefined;
      throw error; // Privacy readers must not act on a partial import. Retry on demand.
    }));
  }

  async function lineage(includeLegacy = false): Promise<Lineage> {
    if (includeLegacy) await repairParents();
    const [edges, optedOut, frozen] = await Promise.all([
      cachedPrefix<string>(EDGE_PREFIX), cachedPrefix<boolean>(OPTOUT_PREFIX), cachedPrefix<string>(FROZEN_PREFIX),
    ]);
    const valid = (record: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(record).filter(([id, value]) => THREAD_ID.test(id) && typeof value === "string" && value.length <= 128)) as Record<string, string>;
    return { edges: valid(edges), optedOut: Object.keys(optedOut).filter((id) => THREAD_ID.test(id)), frozen: valid(frozen) };
  }

  function chiefRoots(names: Record<string, string>) {
    return Object.entries(names).filter(([, name]) => typeof name === "string" && name.toLocaleLowerCase() === "chief").map(([id]) => id);
  }

  async function chiefConversations(current: string | null, names?: Record<string, string>) {
    const coordinator = await coordinatorRole();
    const roots = chiefRoots(names ?? await cachedPrefix<string>(TEAM_PREFIX));
    if (coordinator?.home) roots.push(coordinator.home);
    if (current) roots.push(current);
    return indexChiefChats(kv, roots);
  }

  async function loadInputs(assignments: ReturnType<typeof teamNames>) {
    const [names, memory, records, coordinator] = await Promise.all([assignments, lineage(), readRoles(), coordinatorRole()]);
    const roles = records.map(role => role.name);
    const roots = chiefRoots(names);
    if (coordinator?.home) roots.push(coordinator.home);
    return { names, memory, roles, records, roots, projection: undefined as { key: string; map: Map<string, Placement> } | undefined };
  }

  // Bulk readers without live rows need the full repair. Point reads still
  // verify missing ancestors in BB, even when the stored graph is warm.
  async function placements(chief?: string | null, live?: readonly { id: string; parentThreadId?: string | null }[], lookup?: string) {
    if (!live && !lookup) await repairParents();
    // A role migration can invalidate the projection during dispatch. Reuse
    // this call's assignment read only if no assignment changed in between.
    let assignments: { version: number; read: ReturnType<typeof teamNames> } | undefined;
    for (;;) {
      if (!snapshot && !cachedValues.get(SEEDED)) await ensureSeeded();
      if (!snapshot) {
        if (assignments?.version !== namesVersion) assignments = { version: namesVersion, read: teamNames() };
        snapshot = loadInputs(assignments.read);
      }
      const generation = snapshot;
      try {
        const [inputs, chiefThreadId, earlier] = await Promise.all([
          generation, chief === undefined ? chiefLookup() : chief, earlierChiefsLookup().catch(() => []),
        ]);
        const result = await project(inputs, chiefThreadId, earlier, live, lookup);
        if (generation === snapshot) return result;
      } catch (error) {
        if (generation === snapshot) snapshot = undefined;
        throw error;
      }
    }
  }

  async function project(inputs: Awaited<ReturnType<typeof loadInputs>>, chiefThreadId: string | null, earlier: readonly string[], live?: readonly { id: string; parentThreadId?: string | null }[], lookup?: string) {
    const { names, memory, roles: roleNames, records, roots } = inputs;
    const chiefChats: ChiefChats = chiefThreadId || roots.length
      ? await indexChiefChats(kv, chiefThreadId ? [...roots, chiefThreadId] : roots)
      : new Map();
    let override: Record<string, string> | undefined;
    function setParent(id: string, parent: string) {
      if ((override ?? memory.edges)[id] !== parent) (override ??= { ...memory.edges })[id] = parent;
    }
    for (const row of live ?? []) if (row.parentThreadId) setParent(row.id, row.parentThreadId);
    // Follow a missing link only for an individual lookup, stopping at an assignment.
    const seen = new Set<string>();
    while (lookup && THREAD_ID.test(lookup) && !seen.has(lookup) && seen.size < 64 &&
      !names[lookup] && !chiefChats.has(lookup) && !memory.optedOut.includes(lookup)) {
      seen.add(lookup);
      if (!(override ?? memory.edges)[lookup]) {
        if (live?.some(row => row.id === lookup)) break;
        // A surviving child keeps its remembered edge after deletion. Only a
        // confirmed absence ends that chain. Other errors must reach privacy checks.
        let row: Awaited<ReturnType<typeof bb.sdk.threads.get>>;
        try {
          row = await bb.sdk.threads.get({ threadId: lookup });
        } catch (error) {
          if (isThreadNotFound(error)) break;
          throw error;
        }
        if (row?.id !== lookup) throw new Error("Could not verify thread ancestry");
        if (row.deletedAt != null || !row.parentThreadId) break;
        setParent(lookup, row.parentThreadId);
      }
      lookup = (override ?? memory.edges)[lookup];
    }
    const edges = override ?? memory.edges;
    const key = JSON.stringify([chiefThreadId, earlier, [...chiefChats.keys()]]);
    let map = !override && inputs.projection?.key === key ? inputs.projection.map : undefined;
    if (!map) {
      const ids = new Set([...Object.keys(names), ...Object.keys(edges), ...memory.optedOut, ...Object.keys(memory.frozen), ...chiefChats.keys()]);
      map = resolvePlacements({
        threads: [...ids].map((id) => ({ id, parentThreadId: edges[id] ?? null })),
        teamNames: names,
        roleFor: (name) => agentNameFor(name, roleNames),
        chiefThreadId,
        chiefChatIds: new Set(chiefChats.keys()),
        optedOut: new Set(memory.optedOut),
        earlierChiefIds: new Set(earlier.filter((id) => id !== chiefThreadId)),
      });
      if (!override) inputs.projection = { key, map };
    }
    return { map, chiefChats, lineage: { ...memory, edges }, roles: roleNames, names, records };
  }

  async function placementFor(id: string, parentThreadId?: string | null) {
    const live = parentThreadId === undefined ? undefined : [{ id, parentThreadId }];
    return structuredClone((await placements(undefined, live, id)).map.get(id));
  }

  /**
   * The bot a chat belongs to, the Chief included. An archived chat keeps the
   * bot it had when it was archived (A5b), unless it was given one itself.
   */
  async function botOf(id: string): Promise<string | null> {
    const { map, lineage: memory, roles } = await placements(undefined, undefined, id);
    const placement = map.get(id);
    if (placement?.kind === "chief") return "Chief";
    if (placement?.kind === "agent" && placement.source === "manual") return placement.agent;
    if (memory.frozen[id]) return agentNameFor(memory.frozen[id], roles);
    if (placement?.kind === "agent") return placement.agent;
    return placement?.kind === "chief-helper" ? "Chief" : null;
  }

  // A rollback can change owners and change back without leaving any trace.
  // Only trust message ownership observed during this activation. Task routes
  // have explicit identities and can safely outlive it.
  const loadedAt = Date.now();
  const changes = new Map<string, BotChange>();
  function changingBot(id: string, spawned = false) {
    changes.set(id, { at: Date.now(), spawned });
  }

  // A pin overrides the underlying bot on every part of the conversation.
  // Changing the pin can also reveal that bot again on the previous chat.
  async function changingChief(previous: string | null, next: string | null) {
    const before = previous ? await roleChainIds(kv, previous) : [];
    if (next && before.includes(next)) return;
    const after = next ? await roleChainIds(kv, next) : [];
    // Explicit Chief chats and the stored home stay Chief regardless of the pin.
    const permanent = await chiefConversations(null);
    for (const id of [...before, ...after]) {
      if (!permanent.has(id)) changingBot(id);
    }
  }

  async function rememberParent(threadId: string, parentThreadId: string | null) {
    if (!THREAD_ID.test(threadId)) return;
    // A null parent keeps the old edge: bb releases children when their parent
    // is archived, and a deliberate detach keeps membership too (A5).
    if (parentThreadId === null || !THREAD_ID.test(parentThreadId) || parentThreadId === threadId) return;
    const previous = await kv.get<string>(EDGE_PREFIX + threadId);
    if (previous === parentThreadId) return;
    if (!await kv.get(TEAM_PREFIX + threadId)) changingBot(threadId);
    await kv.set(`${EDGE_PREFIX}${threadId}`, parentThreadId);
    changed("team-lineage");
  }

  /** Freezes the role an archived thread had, as resolved when the archive is handled (A5b). */
  function freeze(threadId: string): Promise<string | null> {
    return serial(async () => {
      if (!THREAD_ID.test(threadId)) return null;
      const placement = await placementFor(threadId);
      if (placement?.kind !== "agent" || placement.source !== "inherited") return null;
      if (!(await findRole(placement.agent))) return null;
      await kv.set(`${FROZEN_PREFIX}${threadId}`, placement.agent);
      changed("team-lineage", "team-names");
      return placement.agent;
    });
  }

  async function unfreeze(threadId: string) {
    await kv.delete(`${FROZEN_PREFIX}${threadId}`);
    changed("team-lineage", "team-names");
  }

  /** "Not on team": no role and no inheritance for this thread and its subtree. */
  async function optOut(threadId: string) {
    if (!THREAD_ID.test(threadId)) throw new TeamError(`"${threadId}" isn't a thread id.`, "invalid_thread");
    changingBot(threadId);
    await kv.delete(`${TEAM_PREFIX}${threadId}`);
    await kv.set(`${OPTOUT_PREFIX}${threadId}`, true);
    changed("team-names", "team-lineage");
  }

  /** A deleted thread ends lineage: purge everything stored about it (H6). */
  async function forget(threadId: string) {
    changes.delete(threadId);
    await Promise.all([EDGE_PREFIX, OPTOUT_PREFIX, FROZEN_PREFIX, TEAM_PREFIX, TASK_PREFIX, TASK_SOURCE_PREFIX, ASSIGNMENT_PREFIX].map((prefix) => kv.delete(`${prefix}${threadId}`)));
    changed("team-names", "team-lineage", "role-tasks");
  }

  // Keep the on-disk role compatible with older Liquid builds, whose role
  // schema is strict. Only creation and routing renames mint an identity.
  const identityKey = (role: RoleRecord) => `role-identity:${role.createdAt}:${roleKey(role.name)}`;
  async function readRole(key: string): Promise<RoleRecord | null> {
    const role = await cached<RoleRecord>(key);
    if (!role || typeof role.name !== "string") return null;
    const [roleId, coordinator] = await Promise.all([cached<string>(identityKey(role)), cached<string>(COORDINATOR)]);
    const isCoordinator = typeof coordinator === "string" && coordinator.toLocaleLowerCase() === role.name.toLocaleLowerCase();
    return { ...structuredClone(role), ...(roleId ? { roleId } : {}), ...(isCoordinator ? { isCoordinator } : {}) };
  }

  // The older build reads role rows with a strict shape, so the derived flag stays out.
  async function writeRole(role: RoleRecord) {
    const { roleId, isCoordinator: _flag, ...stored } = role;
    if (roleId) await kv.set(identityKey(role), roleId);
    await kv.set(roleKey(role.name), stored);
  }

  let seeding: Promise<void> | undefined;
  function ensureSeeded() {
    if (!seeding) {
      seeding = seedDefaults();
      const clear = () => { seeding = undefined; };
      void seeding.then(clear, clear);
    }
    return seeding;
  }

  async function seedDefaults() {
    if (!(await cached<boolean>(SEEDED))) {
      // Defaults get tiny timestamps so they always lead the team, in order.
      await Promise.all(starterRoles.map(role =>
        kv.get(roleKey(role.name)).then((existing) => existing ? undefined : kv.set(roleKey(role.name), { ...role }))));
      await kv.set(SEEDED, true);
    }
  }

  async function listRoles(): Promise<RoleRecord[]> {
    await ensureSeeded();
    return readRoles();
  }

  async function readRoles(): Promise<RoleRecord[]> {
    const keys = await kv.list(ROLE_PREFIX);
    const roles = await Promise.all(keys.map(readRole));
    return roles
      // The Chief tile is drawn on its own, so ordinary lists leave the coordinator out.
      .filter((role): role is RoleRecord => typeof role?.name === "string" && !role.isCoordinator)
      .sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name));
  }

  async function findRole(name: string): Promise<RoleRecord | null> {
    if (!await cached<boolean>(SEEDED)) await listRoles();
    return readRole(roleKey(name));
  }

  /** The one bot that coordinates the others, or null before the coordinator migration has run. */
  async function coordinatorRole(): Promise<RoleRecord | null> {
    const name = await cached<string>(COORDINATOR);
    return typeof name === "string" && name ? findRole(name) : null;
  }

  async function requireRole(name: string): Promise<RoleRecord> {
    const role = await findRole(name);
    if (!role) await rejectDisplayNameAlias(name);
    if (!role) throw new TeamError(`There's no role called "${name}".`, "role_not_found", "Run `bb team list` to see roles, or `bb team role create <name>`.");
    return role;
  }

  async function teamNames(): Promise<Record<string, string>> {
    const entries = Object.entries(await cachedPrefix<string>(TEAM_PREFIX));
    return Object.fromEntries(entries.filter((entry) =>
      typeof entry[1] === "string" && entry[1].length > 0 && entry[1].length <= TEAM_NAME_MAX));
  }

  /** Threads explicitly given to a role (not inherited ones). */
  async function threadIdsFor(roleName: string): Promise<string[]> {
    const names = await teamNames();
    const roles = (await listRoles()).map((role) => role.name);
    if (roleName.toLocaleLowerCase() === "chief") return Object.entries(names).filter(([, name]) => name.toLocaleLowerCase() === "chief").map(([id]) => id);
    const target = agentNameFor(roleName, roles);
    return Object.entries(names).filter(([, name]) => agentNameFor(name, roles) === target).map(([id]) => id);
  }

  async function chiefProfile(): Promise<BotProfile> {
    const role = await coordinatorRole();
    if (role) return { displayName: role.displayName ?? role.name, description: role.description };
    return (await kv.get<BotProfile>("chief-profile")) ?? { displayName: "Chief", description: "" };
  }

  async function listBotProfiles(roles?: RoleRecord[]): Promise<Record<string, BotProfile>> {
    return Object.fromEntries([
      ["Chief", await chiefProfile()],
      ...(roles ?? await listRoles()).map((role) => [role.name, { displayName: role.displayName ?? role.name, description: role.description }]),
    ]);
  }

  // Display labels never become routing keys. Tell CLI/agent callers which key owns one.
  async function rejectDisplayNameAlias(raw: string): Promise<void> {
    const normalized = raw.trim().replace(/\s+/g, " ").toLocaleLowerCase();
    for (const [key, profile] of Object.entries(await listBotProfiles())) {
      if (profile.displayName.toLocaleLowerCase() === normalized && key.toLocaleLowerCase() !== normalized) {
        throw new TeamError(`"${raw.trim()}" is ${key}'s display name; use "${key}".`, "role_display_name", `Use "${key}" as the role in team commands.`);
      }
    }
  }

  async function checkDisplayName(raw: string, owner?: string): Promise<string> {
    const name = raw.trim().replace(/\s+/g, " ");
    if (!name || name.length > TEAM_NAME_MAX) throw new TeamError(`A name needs 1–${TEAM_NAME_MAX} characters.`, "invalid_role_name");
    const lower = name.toLocaleLowerCase();
    const profiles = await listBotProfiles();
    for (const [key, profile] of Object.entries(profiles)) {
      if (key.toLocaleLowerCase() === owner?.toLocaleLowerCase()) continue;
      if (key.toLocaleLowerCase() === lower || profile.displayName.toLocaleLowerCase() === lower) {
        if (key.toLocaleLowerCase() !== lower) {
          throw new TeamError(`"${name}" is ${key}'s display name; use "${key}".`, "role_exists", `Use "${key}" as the role in team commands.`);
        }
        throw new TeamError(`A bot called "${name}" already exists.`, "role_exists");
      }
    }
    return name;
  }

  async function legacyChiefProfile(): Promise<RoleRecord> {
    const look = botLookSchema.safeParse(await kv.get(CHIEF_LOOK_KEY));
    const color = await kv.get<string>(CHIEF_COLOR_KEY);
    return { name: "Chief", createdAt: 0, isCoordinator: true, ...await chiefProfile(),
      eyeColor: DEFAULT_CHIEF_COLORS.eyeColor,
      ...(look.success ? look.data : { shape: null, eyes: null }),
      color: typeof color === "string" && ROLE_COLOR_PATTERN.test(color) ? color : DEFAULT_CHIEF_COLORS.color };
  }

  // Only the explicit Add bot action can claim a hidden default. Keep archived
  // assignments and customizations stored outside the role record protected too.
  async function unusedStarter(role: RoleRecord) {
    if (!isUntouchedStarter(role)) return false;
    const key = role.name.toLocaleLowerCase();
    const [assigned, frozen, skills, avatar, learning] = await Promise.all([
      threadIdsFor(role.name), cachedPrefix<string>(FROZEN_PREFIX),
      kv.get(`role-skills:${key}`), kv.get(`role-avatar:${key}`), kv.get(learningKey(role.name)),
    ]);
    return !assigned.length && !Object.values(frozen).includes(role.name) && !skills && !avatar && !learning;
  }

  function createRole(input: { adoptStarter?: boolean; ephemeral?: boolean; name: string; description?: string; eyes?: string | null; shape?: string | null; eyeColor?: string | null; color?: string | null; execution?: RoleExecution; titanPrivate?: boolean }): Promise<RoleRecord> {
    return serial(async () => {
      const name = cleanRoleName(input.name);
      const existing = await findRole(name);
      refuseCoordinator(existing, "created again");
      reserveCoordinatorName(name);
      const adopt = existing && input.adoptStarter && await unusedStarter(existing);
      await checkDisplayName(name, adopt ? existing.name : undefined);
      if (existing && !adopt) throw new TeamError(`A role called "${name}" already exists.`, "role_exists", `Change it with \`bb team role update "${name}" …\`.`);
      const role: RoleRecord = {
        name,
        description: cleanDescription(input.description) ?? "",
        eyes: cleanEyes(input.eyes) ?? null,
        ...(input.shape === undefined ? {} : { shape: cleanShape(input.shape) ?? null }),
        ...(input.eyeColor === undefined ? {} : { eyeColor: cleanEyeColor(input.eyeColor) ?? null }),
        color: cleanColor(input.color) ?? null,
        ...(input.titanPrivate === undefined ? {} : { titanPrivate: input.titanPrivate }),
        ...(input.execution ? { execution: input.execution } : {}),
        roleId: randomUUID(),
        createdAt: Date.now(),
      };
      if (input.titanPrivate === true && titanPrivacy) await titanPrivacy.blockWhileOff(name);
      await writeRole(role);
      if (!input.ephemeral && initializeSkills) {
        try { await initializeSkills(role); }
        catch (error) { bb.log.warn(`Could not initialize skills for ${name}: ${String(error)}`); }
      }
      changed("team-roles", "team-names");
      return role;
    });
  }

  type RolePatch = { displayName?: string; expectedRoleId?: string; description?: string; eyes?: string | null; shape?: string | null; eyeColor?: string | null; color?: string | null; learning?: boolean; titanPrivate?: boolean; execution?: RoleExecution | null };

  function updateRole(name: string, patch: RolePatch): Promise<RoleRecord> {
    return serial(() => updateRoleNow(name, patch));
  }

  async function updateRoleNow(name: string, patch: RolePatch): Promise<RoleRecord> {
    const chief = name.trim().toLocaleLowerCase() === "chief";
    const stored = chief ? await coordinatorRole() : await requireRole(name);
    const role = stored ?? await legacyChiefProfile();
    if (!stored && (patch.execution !== undefined || patch.titanPrivate !== undefined || patch.learning !== undefined)) {
      throw new TeamError("Migrate Chief before changing defaults.", "role_not_found");
    }
    if (patch.expectedRoleId !== undefined && roleIdentity(role) !== patch.expectedRoleId) {
      throw new TeamError("That bot changed. Open its settings again.", "role_changed");
    }
    const next: RoleRecord = {
      ...role,
      description: cleanDescription(patch.description) ?? role.description,
      eyes: patch.eyes === undefined ? role.eyes : cleanEyes(patch.eyes) ?? null,
      ...(patch.shape === undefined ? {} : { shape: cleanShape(patch.shape) ?? null }),
      ...(patch.eyeColor === undefined ? {} : { eyeColor: cleanEyeColor(patch.eyeColor) ?? null }),
      color: patch.color === undefined ? role.color : cleanColor(patch.color) ?? null,
      ...(patch.learning === undefined ? {} : { learning: patch.learning }),
      ...(patch.titanPrivate === undefined ? {} : { titanPrivate: patch.titanPrivate }),
    };
    if (patch.execution === null) delete next.execution;
    else if (patch.execution) next.execution = patch.execution;
    if (patch.displayName !== undefined) {
      next.displayName = await checkDisplayName(patch.displayName, role.name);
      if (next.isCoordinator && next.displayName === role.name) delete next.displayName;
    }
    if (patch.titanPrivate !== undefined && titanPrivacy) {
      await titanPrivacy.beforePrivacyChange(role, patch.titanPrivate);
    }
    if (stored) await writeRole(next);
    // Mirror Chief edits for older builds and unmigrated installations.
    if (next.isCoordinator) {
      if (patch.description !== undefined || patch.displayName !== undefined)
        await kv.set("chief-profile", { displayName: next.displayName ?? next.name, description: next.description });
      if (patch.shape !== undefined || patch.eyes !== undefined || patch.eyeColor !== undefined)
        await kv.set(CHIEF_LOOK_KEY, { shape: next.shape ?? null, eyes: next.eyes, ...(next.eyeColor === undefined ? {} : { eyeColor: next.eyeColor }) });
      if (patch.color === null) await kv.delete(CHIEF_COLOR_KEY);
      else if (patch.color !== undefined) await kv.set(CHIEF_COLOR_KEY, next.color);
    }
    if (patch.titanPrivate !== undefined) changed("team-roles", "child-privacy", "running-progress");
    else changed("team-roles");
    return next;
  }

  /** Renames a role and moves every thread it owns, archived ones included. */
  function renameRole(oldName: string, newName: string): Promise<{ role: RoleRecord; moved: number }> {
    return serial(() => renameRoleNow(oldName, newName));
  }
  async function renameRoleNow(oldName: string, newName: string): Promise<{ role: RoleRecord; moved: number }> {
    const role = await requireRole(oldName);
    // The routing name stays Chief. A display name still works.
    refuseCoordinator(role, "renamed");
    const name = cleanRoleName(newName);
    reserveCoordinatorName(name);
    await checkDisplayName(name, role.name);
    const sameRole = name.toLocaleLowerCase() === role.name.toLocaleLowerCase();
    if (!sameRole && await findRole(name)) throw new TeamError(`A role called "${name}" already exists.`, "role_exists");
    const ids = await threadIdsFor(role.name);
    await Promise.all(ids.map((id) => kv.set(`${TEAM_PREFIX}${id}`, name)));
    const frozen = Object.entries((await lineage()).frozen).filter(([, value]) => value.toLocaleLowerCase() === role.name.toLocaleLowerCase());
    await Promise.all(frozen.map(([id]) => kv.set(`${FROZEN_PREFIX}${id}`, name)));
    if (!sameRole) await kv.delete(roleKey(role.name));
    const ownTasks = Object.entries(await tasks()).filter(([, task]) => task.role.toLocaleLowerCase() === role.name.toLocaleLowerCase());
    await Promise.all(ownTasks.map(([id, task]) => kv.set(`${TASK_PREFIX}${id}`, { ...task, role: name })));
    const { displayName: _previousDisplayName, ...record } = role;
    const next = { ...record, name, roleId: record.roleId ?? randomUUID() };
    await writeRole(next);
    // The first routing rename gives a legacy bot a UUID. Its old identity
    // can occur on either side, including tasks owned by another bot.
    if (!role.roleId) {
      const previous = roleIdentity(role);
      const routes = await readPrefix<Assignment>(ASSIGNMENT_PREFIX);
      for (const [id, route] of Object.entries(routes)) {
        if (route.from !== previous && route.to !== previous) continue;
        await kv.set(ASSIGNMENT_PREFIX + id, {
          ...route,
          from: route.from === previous ? next.roleId : route.from,
          to: route.to === previous ? next.roleId : route.to,
        });
      }
    }
    if (!sameRole && role.roleId) await kv.delete(identityKey(role));
    if (!sameRole) {
      const keys = ["role-skills:", "role-avatar:", "bot-start:", TITAN_BOT_ON_SINCE_PREFIX, CHAT_STEPS_PREFIX].map(prefix => (bot: string) => prefix + bot.trim().toLocaleLowerCase());
      for (const key of [...keys, learningKey]) {
        const value = await kv.get<unknown>(key(role.name));
        if (value == null) continue;
        await kv.set(key(name), value);
        await kv.delete(key(role.name));
      }
    }
    changed("team-roles", "team-names", "team-lineage", "role-skills", "role-avatars", "learning-card", "role-tasks", "chat-steps");
    return { role: next, moved: ids.length };
  }

  /** Deletes a role. Threads it owns must be unassigned first, or with `unassign`. */
  type DeleteOptions = { unassign: boolean; deleteLearning: boolean; expectedRoleId?: string };
  async function deletionTarget(name: string, expectedRoleId?: string) {
    if (name.trim().toLowerCase() === "chief") throw new TeamError("Chief can’t be deleted.", "coordinator_role");
    const role = await requireRole(name);
    refuseCoordinator(role, "deleted");
    if (expectedRoleId !== undefined && roleIdentity(role) !== expectedRoleId) {
      throw new TeamError("That bot changed. Open its settings again.", "role_changed");
    }
    return role;
  }
  async function botHasLearning(name: string, expectedRoleId: string) {
    const role = await deletionTarget(name, expectedRoleId);
    return Boolean(await kv.get(learningKey(role.name)));
  }
  function deleteRole(name: string, options: DeleteOptions) {
    return serial(() => deleteRoleNow(name, options));
  }
  async function deleteRoleNow(name: string, { unassign, deleteLearning, expectedRoleId }: DeleteOptions) {
    const role = await deletionTarget(name, expectedRoleId);
    if (!deleteLearning && await kv.get(learningKey(role.name))) {
      throw new TeamError(`${role.name} has a saved learning record.`, "learning_history_exists",
        `Export it with \`bb team learn "${role.name}" show --all --json\`. Add --delete-learning only when the user approves deleting it.`);
    }
    const ids = await threadIdsFor(role.name);
    if (ids.length > 0 && !unassign) {
      throw new TeamError(`${role.name} still has ${ids.length} thread${ids.length === 1 ? "" : "s"}.`, "role_has_threads",
        `Add --unassign to delete it and unassign them, or move them first with \`bb team assign <thread> <role>\`.`);
    }
    for (const id of ids) changingBot(id);
    await Promise.all(ids.map((id) => kv.delete(`${TEAM_PREFIX}${id}`)));
    // The role's history closes; inherited threads re-resolve upward.
    const frozen = Object.entries((await lineage()).frozen).filter(([, value]) => value.toLocaleLowerCase() === role.name.toLocaleLowerCase());
    await Promise.all(frozen.map(([id]) => kv.delete(`${FROZEN_PREFIX}${id}`)));
    const ownTasks = Object.entries(await tasks()).filter(([, task]) => task.role.toLocaleLowerCase() === role.name.toLocaleLowerCase());
    await Promise.all(ownTasks.flatMap(([id]) => [
      kv.delete(`${TASK_PREFIX}${id}`), kv.delete(`${TASK_SOURCE_PREFIX}${id}`), kv.delete(`${ASSIGNMENT_PREFIX}${id}`),
    ]));
    await kv.delete(roleKey(role.name));
    if (role.roleId) await kv.delete(identityKey(role));
    await kv.delete(`role-skills:${role.name.trim().toLocaleLowerCase()}`);
    await kv.delete(`role-avatar:${role.name.trim().toLocaleLowerCase()}`);
    await kv.delete(titanBotOnSinceKey(role.name));
    await kv.delete(chatStepsKey(role.name));
    await kv.delete("bot-start:" + role.name.trim().toLocaleLowerCase());
    await kv.delete(learningKey(role.name));
    changed("team-roles", "team-names", "team-lineage", "role-skills", "role-avatars", "learning-card", "role-tasks", "chat-steps");
    return { name: role.name, unassigned: ids.length };
  }

  /**
   * Gives a thread to a role. The sidebar's "Custom name…" creates the role
   * on the fly; the CLI asks for an existing role unless told to create it.
   */
  async function assign(threadId: string, roleName: string, { create, spawned }: { create: boolean; spawned?: boolean }): Promise<RoleRecord> {
    if (!THREAD_ID.test(threadId)) throw new TeamError(`"${threadId}" isn't a thread id.`, "invalid_thread");
    const role = (await findRole(roleName)) ?? (create ? await createRole({ name: roleName }) : await requireRole(roleName));
    return assignRecord(threadId, role, spawned);
  }

  // Before coordinator migration Chief has a profile, but no assignable role.
  // Only the dedicated New chat path can bind a newly spawned chat to it.
  async function assignChiefChat(threadId: string) {
    if (!THREAD_ID.test(threadId)) throw new TeamError(`"${threadId}" isn't a thread id.`, "invalid_thread");
    return assignRecord(threadId, await coordinatorRole() ?? await legacyChiefProfile(), true);
  }

  async function assignRecord(threadId: string, role: RoleRecord, spawned?: boolean) {
    await beforeAssign?.(threadId, role);
    // thread.created may have recorded the parent before spawn returned.
    // That initial edge is not a reassignment of an existing chat.
    if (await kv.get(TEAM_PREFIX + threadId) !== role.name) changingBot(threadId, spawned);
    await kv.set(`${TEAM_PREFIX}${threadId}`, role.name);
    await kv.delete(`${OPTOUT_PREFIX}${threadId}`);
    changed("team-names", "team-lineage");
    return role;
  }

  /** Clears the thread's own role and any "Not on team": it follows its parent again. */
  async function unassign(threadId: string): Promise<string | null> {
    const previous = (await kv.get<string>(`${TEAM_PREFIX}${threadId}`)) ?? null;
    if (previous || await kv.get(OPTOUT_PREFIX + threadId)) changingBot(threadId);
    await kv.delete(`${TEAM_PREFIX}${threadId}`);
    await kv.delete(`${OPTOUT_PREFIX}${threadId}`);
    changed("team-names", "team-lineage");
    return previous;
  }

  /**
   * Every thread a role has: its own and inherited live threads, plus archived
   * threads given to it or frozen with it at archive time. Archives from before
   * lineage existed, with no role of their own, have unknown ownership (A5b).
   */
  async function members(roleName: string): Promise<{ id: string; archivedOnly: boolean }[]> {
    return (await membersOf([roleName]))[0];
  }

  /** members() for several roles from one placement read, in the order given. */
  async function membersOf(roleNames: readonly string[]): Promise<{ id: string; archivedOnly: boolean }[][]> {
    const { map, lineage: memory, roles, names } = await placements();
    return roleNames.map((roleName) => {
      const target = agentNameFor(roleName, roles);
      const isChief = roleName.toLocaleLowerCase() === "chief";
      const live = [...map.entries()].filter(([, placement]) => isChief ? placement.kind === "chief" : placement.kind === "agent" && placement.agent === target).map(([id]) => id);
      const explicit = new Set(Object.entries(names).filter(([, name]) => isChief ? name.toLocaleLowerCase() === "chief" : agentNameFor(name, roles) === target).map(([id]) => id));
      const frozen = Object.entries(memory.frozen).filter(([id, value]) => (isChief ? value.toLocaleLowerCase() === "chief" : agentNameFor(value, roles) === target) && !explicit.has(id)).map(([id]) => id);
      return [...new Set([...live, ...frozen])].map((id) => ({ id, archivedOnly: !explicit.has(id) && !live.includes(id) }));
    });
  }

  async function listThreads(ids: readonly string[], archived: boolean): Promise<unknown[]> {
    const pages: unknown[] = [];
    for (let index = 0; index < ids.length; index += 200) {
      const chunk = ids.slice(index, index + 200);
      pages.push(...(await bb.sdk.threads.list({ threadIds: chunk, archived, limit: 200 }).catch(() => []) as unknown[]));
    }
    return pages;
  }

  /** Every thread a role has had, newest first, archived ones included. */
  async function history(roleName: string, { summaries }: { summaries: number }) {
    const owned = await members(roleName);
    if (owned.length === 0) return [];
    const ids = owned.map((member) => member.id);
    const explicit = new Set(roleName.toLocaleLowerCase() === "chief" ? ids : await threadIdsFor(roleName));
    const memory = await lineage();
    const [active, archived] = await Promise.all([listThreads(ids, false), listThreads(ids, true)]);
    const rows = new Map<string, { threadId: string; title: string; archived: boolean; updatedAt: number; status: string }>();
    for (const raw of [...active, ...archived]) {
      const thread = raw as { id?: unknown; title?: unknown; archivedAt?: unknown; updatedAt?: unknown; status?: unknown; visibility?: unknown };
      if (typeof thread.id !== "string" || !THREAD_ID.test(thread.id) || thread.visibility === "hidden") continue;
      const isArchived = typeof thread.archivedAt === "number";
      // An archived thread counts only when it was given to the role or frozen with it.
      if (isArchived && !explicit.has(thread.id) && !memory.frozen[thread.id]) continue;
      rows.set(thread.id, {
        threadId: thread.id,
        title: typeof thread.title === "string" && thread.title ? thread.title : "Untitled thread",
        archived: isArchived,
        updatedAt: typeof thread.updatedAt === "number" ? thread.updatedAt : 0,
        status: typeof thread.status === "string" ? thread.status : "idle",
      });
    }
    const sorted = [...rows.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    return Promise.all(sorted.map(async (row, index) => ({
      ...row,
      summary: index < summaries
        ? summarize(await bb.sdk.threads.output({ threadId: row.threadId }).then((result) => result.output).catch(() => null))
        : null,
    })));
  }

  /**
   * Sets or clears a role's main chat. Only a chat given to this role directly
   * (not a helper it inherited) and not marked as a task qualifies, so a
   * reassignment can't expose another role's chat and a task never becomes the
   * main chat. Liveness and linked-chain parts are the caller's check.
   */
  function setHome(roleName: string, threadId: string | null): Promise<RoleRecord> {
    return serial(() => setHomeNow(roleName, threadId));
  }
  async function setHomeNow(roleName: string, threadId: string | null): Promise<RoleRecord> {
    const role = await requireRole(roleName);
    if (threadId !== null) {
      if (!THREAD_ID.test(threadId)) throw new TeamError(`"${threadId}" isn't a thread id.`, "invalid_thread");
      const placement = await placementFor(threadId);
      if (role.isCoordinator) {
        // Any chat that isn't another bot's can lead the team.
        if (placement?.kind === "agent") throw new TeamError(`That chat belongs to ${placement.agent}.`, "not_role_thread", "Pick a chat that isn't another bot's.");
      } else if (placement?.kind !== "agent" || placement.agent !== role.name) {
        throw new TeamError(`That chat doesn't belong to ${role.name}.`, "not_role_thread", `Give it to ${role.name} first with \`bb team assign <thread> "${role.name}"\`.`);
      }
      // Only a chat given to the role directly; a helper that inherits the role from its parent is someone's task.
      if (placement?.kind === "agent" && placement.source !== "manual") {
        throw new TeamError(`That chat is a helper inside another chat, not ${role.name}'s own chat.`, "not_direct_chat");
      }
      if ((await kv.get(`${TASK_PREFIX}${threadId}`)) != null) {
        throw new TeamError(`That chat is one of ${role.name}'s tasks, so it can't be the main chat.`, "task_not_home", "Start a main chat instead, or pick a chat that isn't a task.");
      }
      // Once written, the home itself makes the entire conversation Chief.
      if (role.isCoordinator && placement?.kind !== "chief") await changingChief(null, threadId);
    }
    if (role.isCoordinator && role.home && role.home !== threadId) {
      for (const id of await roleChainIds(kv, role.home)) await kv.set(`${TEAM_PREFIX}${id}`, role.name);
      changed("team-names", "team-lineage");
    }
    const { home: _previous, ...rest } = role;
    const next: RoleRecord = threadId === null ? rest : { ...rest, home: threadId };
    await writeRole(next);
    changed("team-roles");
    return next;
  }

  /**
   * Starts a role's main chat once. Two first sends from separate windows run
   * one at a time; the second sees the first one's live chat and gets an error
   * naming it instead of creating a duplicate. `liveHome` resolves a stored home
   * to its active thread id, or null when it is archived, deleted or moved.
   */
  function startHome(roleName: string, liveHome: (storedId: string, role: string) => Promise<string | null>, spawn: () => Promise<string>): Promise<string> {
    return serial(async () => {
      const role = await requireRole(roleName);
      const existing = role.home ? await liveHome(role.home, role.name) : null;
      if (existing) throw new TeamError(`${role.name} already has a main chat.`, "home_exists", `Open @thread:${existing}.`);
      const threadId = await spawn();
      await setHomeNow(role.name, threadId);
      return threadId;
    });
  }

  function assignment(threadId: string) {
    return kv.get<Assignment>(ASSIGNMENT_PREFIX + threadId);
  }

  // A caller may dispatch under a different parent. Never infer the caller from the tree.
  async function assignedBy(caller: string | undefined, recipient: RoleRecord, action: Assignment["action"]) {
    if (!caller || !THREAD_ID.test(caller)) return;
    const placement = await placementFor(caller);
    const sender = placement?.kind === "chief" ? await coordinatorRole() ?? await legacyChiefProfile()
      : placement?.kind === "agent" ? await findRole(placement.agent) : null;
    if (sender) return { caller, from: roleIdentity(sender), to: roleIdentity(recipient), action };
  }

  async function markTask(threadId: string, record: RoleTaskRecord, source?: TaskSource, route?: Assignment) {
    if (!THREAD_ID.test(threadId)) return;
    const sourcePath = `${TASK_SOURCE_PREFIX}${threadId}`;
    if (source) await kv.set(sourcePath, source);
    else await kv.delete(sourcePath);
    await kv.set(`${TASK_PREFIX}${threadId}`, record);
    if (route) await kv.set(ASSIGNMENT_PREFIX + threadId, route);
    else await kv.delete(ASSIGNMENT_PREFIX + threadId);
    changed("role-tasks");
  }

  async function tasks(): Promise<Record<string, RoleTaskRecord>> {
    const raw = await readPrefix<RoleTaskRecord>(TASK_PREFIX);
    return Object.fromEntries(Object.entries(raw).filter(([id, value]) => THREAD_ID.test(id) && typeof value?.role === "string"
      && (value.origin === null || (typeof value.origin === "string" && THREAD_ID.test(value.origin))) && typeof value.createdAt === "number"));
  }

  return {
    listBotProfiles, legacyChiefProfile, listRoles, findRole, coordinatorRole, setHome, startHome, markTask, tasks, assignment, assignedBy, requireRole, teamNames, threadIdsFor, createRole, updateRole, renameRole, botHasLearning, deleteRole, assign, assignChiefChat, unassign, history,
    taskSources: () => readPrefix<TaskSource>(TASK_SOURCE_PREFIX),
    // Consumers may mutate returned maps and records. Keep the warm copy private.
    placements: async (...args: Parameters<typeof placements>) => structuredClone(await placements(...args)),
    lineage, placementFor, botOf, loadedAt, botChange: (id: string) => changes.get(id), changingChief, chiefConversations, members, membersOf, rememberParent, freeze, unfreeze, optOut, forget,
    serialRoleChange: serial,
    /** The server's effective Chief, used when resolving placements. */
    useChief: (lookup: () => Promise<string | null>) => { chiefLookup = lookup; },
    /** Chiefs replaced by a Chief switch, so their helpers stay the Chief's helpers. */
    useEarlierChiefs: (lookup: () => Promise<readonly string[]>) => { earlierChiefsLookup = lookup; },
  };
}

export type TeamStore = ReturnType<typeof createTeamStore>;
