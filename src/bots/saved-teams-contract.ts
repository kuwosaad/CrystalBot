import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { roleIdentity, TEAM_NAME_MAX } from "../team/team";

export const MAX_SAVED_TEAMS = 30;
export const MAX_TEAM_MEMBERS = 30;

const member = z.object({
  name: z.string().min(1).max(TEAM_NAME_MAX),
  createdAt: z.number(),
  roleId: z.string().uuid().optional(),
}).strict();
const members = z.array(member).max(MAX_TEAM_MEMBERS);
const name = z.string().min(1).max(TEAM_NAME_MAX).regex(/\S/);
const version = z.string().min(1).max(64);
const team = z.object({ name, version, members }).strict();
export type SavedTeam = z.infer<typeof team>;
export const storedTeams = z.array(team.extend({ members: members.min(2) })).max(MAX_SAVED_TEAMS);

export function sameMembers(a: SavedTeam["members"], b: SavedTeam["members"]) {
  return a.length === b.length && a.every((member) =>
    b.some((other) => other.name === member.name && roleIdentity(other) === roleIdentity(member)));
}

export const savedTeamsContract = defineRpcContract({
  listSavedTeams: {
    input: z.null(),
    output: z.array(team).max(MAX_SAVED_TEAMS),
    tags: () => ["saved-teams", "team-roles"],
  },
  saveTeam: {
    input: z.object({ name, version: version.nullable(), members: members.min(2) }).strict(),
    output: z.string().nullable(),
  },
  forgetTeam: {
    input: z.object({ version, confirmed: z.literal(true) }).strict(),
    output: z.string().nullable(),
  },
});
