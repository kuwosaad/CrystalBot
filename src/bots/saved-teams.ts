import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import { MAX_SAVED_TEAMS, sameMembers, savedTeamsContract, storedTeams, type SavedTeam } from "./saved-teams-contract";
import { roleIdentity, type RoleRecord } from "../team/team";

const key =
  "saved-mention-teams:v1";
const conflict = "This team changed. Close the editor and try again.";

function available(members: SavedTeam["members"], roles: RoleRecord[]) {
  return new Set(members.map((m) => m.name)).size === members.length &&
    members.every((m) => roles.some((role) => role.name === m.name && roleIdentity(role) === roleIdentity(m)));
}

export function registerSavedTeams(bb: BbPluginApi, roles: () => Promise<RoleRecord[]>) {
  const kv = bb.storage.kv;
  async function read() {
    const value = await kv.get<unknown>(key);
    return value === undefined ? [] : storedTeams.parse(value);
  }

  // KV has no compare-and-set. Serialize this installation's RPC writes before checking versions.
  let pending = Promise.resolve();
  function change(version: string | null, draft?: Pick<SavedTeam, "name" | "members">) {
    const result = pending.then(async () => {
      const teams = await read();
      const index = teams.findIndex((team) => team.version === version);
      if (index < 0 && (version !== null || !draft)) return conflict;
      if (!draft) {
        teams.splice(index, 1);
      } else {
        const name = draft.name.trim();
        if (/[\p{Cc}\p{Bidi_Control}]/u.test(name)) return "Use a single line for the team name.";
        if (!available(draft.members, await roles())) return "A bot changed. Pick your bots again.";
        if (index < 0 && teams.length >= MAX_SAVED_TEAMS) return "Forget a saved team to make room.";
        for (const other of teams) {
          if (other.version === version) continue;
          if (other.name.toLowerCase() === name.toLowerCase()) return "That team name is taken. Pick another.";
          if (sameMembers(other.members, draft.members)) return "These bots are already saved together.";
        }
        teams[index < 0 ? teams.length : index] = { name, version: randomUUID(), members: draft.members };
      }
      await kv.set(key, storedTeams.parse(teams));
      bb.rpc.experimental_invalidate(["saved-teams"]);
      return null;
    });
    pending = result.then(() => undefined, () => undefined);
    return result;
  }

  bb.rpc.register(savedTeamsContract, {
    async listSavedTeams() {
      const teams = await read();
      if (!teams.length) return [];
      const visible = await roles();
      return teams.map((team) => available(team.members, visible) ? team : { ...team, members: [] });
    },
    saveTeam: ({ version, name, members }) => change(version, { name, members }),
    forgetTeam: ({ version, confirmed }) => confirmed ? change(version) : Promise.resolve("Confirm before forgetting a team."),
  });
}
