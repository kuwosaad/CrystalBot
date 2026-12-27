import type { RoleRecord } from "./team";
import type { TeamStore } from "./team-store";

const unavailable = { privacyUnavailable: true } as const;
const hidden = { privateHandoff: true } as const;
const unknown = { unknownRole: true } as const;
type PreviewBlock = typeof unavailable | typeof hidden | typeof unknown | null;

/** One snapshot for privacy and verification within a single childRows request. */
export function boardPrivacy(
  team: TeamStore,
  isPrivate: (role: RoleRecord) => Promise<boolean>,
  captureEnabled: (id: string) => Promise<boolean | null>,
  chief?: RoleRecord,
) {
  let placements: ReturnType<TeamStore["placements"]> | undefined;
  const snapshot = () => placements ??= team.placements();
  let roles: ReturnType<TeamStore["listRoles"]> | undefined;
  const checks = new Map<string, Promise<PreviewBlock>>();
  async function botOf(id: string) {
    const placement = (await snapshot()).map.get(id);
    return placement?.kind === "agent" ? placement.agent : null;
  }

  async function check(id: string): Promise<PreviewBlock> {
    const { lineage, names, map } = await snapshot();
    if (lineage.optedOut.includes(id)) return unknown;
    const name = chief && map.get(id)?.kind === "chief" ? chief.name : names[id] || lineage.frozen[id] || await botOf(id);
    // Ordinary BB helpers need no bot or Titan configuration.
    if (!name) return null;
    const bots = await (roles ??= team.listRoles());
    const role = chief && name === chief.name ? chief : bots.find(bot => bot.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase());
    if (!role) return unknown;
    if (await isPrivate(role)) return hidden;
    const enabled = await captureEnabled(id);
    if (enabled === null) return unavailable;
    return enabled ? null : hidden;
  }

  async function previewBlock(id: string): Promise<PreviewBlock> {
    try {
      const { lineage } = await snapshot();
      const seen = new Set<string>();
      for (let current: string | undefined = id; current; current = lineage.edges[current]) {
        if (seen.has(current) || seen.size >= 64) return unavailable;
        seen.add(current);
        if (!checks.has(current)) checks.set(current, check(current));
        const block = await checks.get(current);
        if (block) return block;
      }
      return null;
    } catch {
      return unavailable;
    }
  }

  async function publicRole(id: string, messageAt?: number, sentAt?: number | null) {
    const { map, records, lineage } = await snapshot();
    const placement = map.get(id);
    const role = placement?.kind === "chief" ? chief
      : placement?.kind === "agent" ? records.find(bot => bot.name === placement.agent) : undefined;
    if (!role || await previewBlock(id)) return null;
    if (messageAt === undefined) return role;
    // A change anywhere up to the nearest direct owner affects an inherited bot.
    const change = { at: team.loadedAt, spawned: false };
    for (let current = id; current; current = lineage.edges[current]) {
      const saved = team.botChange(current);
      const owner = map.get(current);
      if (saved) {
        change.at = Math.max(change.at, saved.at);
        // A child cannot inherit proof that its parent was freshly spawned.
        if (current === id && owner?.kind === "agent" && owner.source === "manual")
          change.spawned = saved.spawned === true;
      }
      if (owner?.kind !== "agent" || owner.source !== "inherited") break;
    }
    if (messageAt <= change.at) return null;
    // A newly spawned sender had no previous owner. For every other sender
    // require proof that this particular send began after the last change.
    if (sentAt === undefined || change.spawned) return role;
    return sentAt !== null && sentAt > change.at && sentAt <= messageAt ? role : null;
  }

  return { botOf, previewBlock, publicRole };
}
