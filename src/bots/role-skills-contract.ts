import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

/** Shared by the server (role-skills.ts) and the peek page; no Node APIs here. */

export const ROLE_SKILLS_MAX = 20;

export const roleSkill = z.object({
  name: z.string(),
  description: z.string(),
  /** Absolute path to the skill's SKILL.md on the bb server machine. */
  path: z.string(),
  addedAt: z.number(),
}).strict();
export type RoleSkill = z.infer<typeof roleSkill>;

const roleName = z.string().min(1).max(40);
const expectedRoleId = z.string().min(1).max(64).optional();

export const roleSkillsContract = defineRpcContract({
  listRoleSkills: {
    input: z.object({ role: roleName }).strict(),
    output: z.array(roleSkill).max(ROLE_SKILLS_MAX),
    tags: ({ role }) => [`role-skills:${role.toLocaleLowerCase()}`, "role-skills"],
  },
  addRoleSkill: {
    input: z.object({ role: roleName, expectedRoleId, skill: z.string().min(1).max(1000) }).strict(),
    output: roleSkill,
  },
  removeRoleSkill: {
    input: z.object({ role: roleName, expectedRoleId, name: z.string().min(1).max(64) }).strict(),
    output: z.object({ removed: z.boolean() }).strict(),
  },
});
