import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { lstat, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { roleIdentity, type RoleRecord } from "../team/team";
import type { TeamStore } from "../team/team-store";
import { ROLE_SKILLS_MAX, roleSkill, type RoleSkill } from "./role-skills-contract";

export { roleSkillsContract, type RoleSkill } from "./role-skills-contract";

/**
 * A personal skill set for each role. A role keeps references to SKILL.md
 * files; threads started into the role, or assigned to it, are told which
 * skills they have and where to read them. Delivering the list in the thread
 * itself works for every provider (Claude Code, Codex, Gemini), whereas bb's
 * own skill catalog can't be scoped to some threads only.
 *
 * Storage: role-skills:<lowercase role> → RoleSkill[]
 */

const PREFIX = "role-skills:";
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const PERSONAL_SKILL_INLINE_MAX_BYTES = 4096;
/** Headroom below BB's 32,768-char dynamic instructions limit for role intro and Chief prompt. */
const SKILLS_BLOCK_MAX_CHARS = 24_000;

export class RoleSkillError extends Error {
  constructor(message: string, readonly code: string, readonly hint?: string) {
    super(message);
  }
}

/** The rules this build ships: beside the source, or one or two folders up from the built server. */
function shippedRules(): string | undefined {
  return ["", "../", "../../"].map(up => fileURLToPath(new URL(`${up}skills/house-rules/SKILL.md`, import.meta.url))).find(path => existsSync(path));
}

const key = (role: string) => `${PREFIX}${role.trim().toLocaleLowerCase()}`;

/** Reads `name` and `description` from a SKILL.md's YAML frontmatter. */
export function parseSkillFrontmatter(text: string): { name: string | null; description: string | null } {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return { name: null, description: null };
  const field = (field: string) => {
    const line = match[1].split(/\r?\n/).find((entry) => entry.startsWith(`${field}:`));
    return line ? line.slice(field.length + 1).trim().replace(/^["']|["']$/g, "") || null : null;
  };
  return { name: field("name"), description: field("description") };
}

/** Strips leading YAML frontmatter from a SKILL.md and trims surrounding whitespace. */
export function stripSkillFrontmatter(text: string): string {
  const cleaned = text.replace(/^\uFEFF/, "");
  const match = cleaned.match(/^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/);
  return (match ? cleaned.slice(match[0].length) : cleaned).trim();
}

async function readInlinePersonalSkill(path: string): Promise<string | null> {
  if (!isAbsolute(path)) return null;
  const info = await stat(path).catch(() => null);
  if (!info?.isFile() || info.size > PERSONAL_SKILL_INLINE_MAX_BYTES) return null;
  const raw = await readFile(path, "utf8").catch(() => null);
  if (raw === null || Buffer.byteLength(raw, "utf8") > PERSONAL_SKILL_INLINE_MAX_BYTES) return null;
  const body = stripSkillFrontmatter(raw);
  return body || null;
}

function skillBullets(skills: readonly RoleSkill[]): string[] {
  return skills.map((skill) => `- **${skill.name}**: ${skill.description || "no description"} Read: \`${skill.path}\``);
}

function fallbackSkillsBlock(role: string, skills: readonly RoleSkill[]): string {
  return [
    `## Your skills (${role})`,
    `As the ${role}, you have these skills. Read your personal role skill first on every task: ${skills[0].name}. When a task matches another skill, read its SKILL.md first and follow it (any folder next to it, like references/ or scripts/, belongs to the skill):`,
    ...skillBullets(skills),
  ].join("\n");
}

/** The block a role's thread gets, in its first prompt or as a message on assignment. */
export async function skillsBlock(role: string, skills: readonly RoleSkill[]): Promise<string> {
  if (skills.length === 0) return "";
  const [first, ...rest] = skills;
  // AGENTS.md already supplies the shared rules. Keep other references
  // as references, even when there is no personal role skill.
  if (first.name === "house-rules") return rest.length ? [`## Your skills (${role})`, ...skillBullets(rest)].join("\n") : "";
  const inlined = await readInlinePersonalSkill(first.path);
  if (!inlined) return fallbackSkillsBlock(role, skills);
  const sections = [
    `## Your skills (${role})\nYour personal role skill (${first.name}) is already included below, so you don't need to open its SKILL.md file. Its folder is \`${dirname(first.path)}\` (resolve any relative links or sibling folders like references/ or scripts/ from there).`,
    inlined,
  ];
  if (rest.length > 0) {
    sections.push([
      "Other skills (read a skill's SKILL.md first when a task matches it; any folder next to it, like references/ or scripts/, belongs to the skill):",
      ...skillBullets(rest),
    ].join("\n"));
  }
  const block = sections.join("\n\n");
  return block.length <= SKILLS_BLOCK_MAX_CHARS ? block : fallbackSkillsBlock(role, skills);
}

export interface RoleSkillsOptions {
  team: Pick<TeamStore, "requireRole" | "serialRoleChange" | "listRoles" | "coordinatorRole">;
}

export function createRoleSkills(bb: BbPluginApi, options: RoleSkillsOptions) {
  const kv = bb.storage.kv;

  async function list(role: string): Promise<RoleSkill[]> {
    const parsed = z.array(roleSkill).safeParse(await kv.get<unknown>(key(role)));
    if (!parsed.success) return [];
    // A plugin update moves the managed install folder, so saved paths to its rules go stale.
    return parsed.data.map(skill => skill.name === "house-rules" && /[\\/]skills[\\/]house-rules[\\/]SKILL\.md$/.test(skill.path) && !existsSync(skill.path)
      ? { ...skill, path: shippedRules() ?? skill.path } : skill);
  }

  /** Accepts an installed user skill's name, a skill folder, or a SKILL.md path on the server machine. */
  async function resolve(reference: string): Promise<{ path: string; text: string }> {
    const raw = reference.trim();
    const candidates: string[] = [];
    if (NAME.test(raw)) {
      const dataDir = bb.server.experimental_dataDir;
      if (dataDir) candidates.push(join(dataDir, "skills", raw, "SKILL.md"));
    } else if (isAbsolute(raw)) {
      const path = normalize(raw);
      candidates.push(path.endsWith(".md") ? path : join(path, "SKILL.md"));
    } else {
      throw new RoleSkillError(`"${raw}" isn't a skill name or an absolute path.`, "invalid_skill",
        "Pass an installed skill's name (e.g. character-avatar) or the absolute path to its SKILL.md or folder.");
    }
    for (const path of candidates) {
      const info = await stat(path).catch(() => null);
      if (!info?.isFile()) continue;
      if (info.size > 512 * 1024) throw new RoleSkillError("That SKILL.md is over 512 KB.", "skill_too_large");
      return { path, text: await readFile(path, "utf8") };
    }
    throw new RoleSkillError(`No SKILL.md found for "${raw}".`, "skill_not_found",
      NAME.test(raw) ? `Looked in ~/.bb/skills/${raw}/. Pass the absolute path to the skill's SKILL.md instead.` : "Check the path; it must exist on the machine running bb.");
  }

  // Use the role store's write queue so a parallel edit or rename cannot
  // overwrite another skill change. File reads happen before taking the lock.
  function edit<T>(role: string, expectedRoleId: string, apply: (skills: RoleSkill[]) => Promise<T>) {
    return options.team.serialRoleChange(async () => {
      const current = await options.team.requireRole(role);
      if (roleIdentity(current) !== expectedRoleId) {
        throw new RoleSkillError("This bot changed. Reopen its settings.", "role_changed");
      }
      return apply(await list(role));
    });
  }

  async function readSkill(reference: string): Promise<RoleSkill> {
    const { path, text } = await resolve(reference);
    const meta = parseSkillFrontmatter(text);
    const name = (meta.name ?? path.split("/").slice(-2, -1)[0] ?? "skill").toLowerCase();
    if (!NAME.test(name)) throw new RoleSkillError(`The skill's name "${name}" isn't valid.`, "invalid_skill_name", "Use lowercase letters, numbers and hyphens in the frontmatter name.");
    return { name, description: (meta.description ?? "").slice(0, 300), path, addedAt: Date.now() };
  }

  async function add(role: string, reference: string, expectedRoleId: string): Promise<RoleSkill> {
    const skill = await readSkill(reference);
    const { name } = skill;
    return edit(role, expectedRoleId, async skills => {
      const index = skills.findIndex(skill => skill.name === name);
      if (index < 0 && skills.length >= ROLE_SKILLS_MAX) throw new RoleSkillError(`A role can have at most ${ROLE_SKILLS_MAX} skills.`, "too_many_skills");
      // Refreshing the first skill must keep it first in the briefing.
      if (index < 0) skills.push(skill);
      else skills[index] = skill;
      await kv.set(key(role), skills);
      bb.rpc.experimental_invalidate(["role-skills", `role-skills:${role.toLocaleLowerCase()}`]);
      return skill;
    });
  }

  // Called inside createRole's serial write. Calling add here would queue behind ourselves.
  async function initialize(role: RoleRecord, privateDir = join(bb.server.experimental_dataDir || join(homedir(), ".bb"), "private-role-skills")) {
    const lower = role.name.toLowerCase();
    const slug = lower.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
      || "bot-" + createHash("sha256").update(lower).digest("hex").slice(0, 12);
    // Renames keep the original file, so check actual attachments, not current role names.
    const roles = await options.team.listRoles();
    const coordinator = await options.team.coordinatorRole();
    if (coordinator) roles.push(coordinator);
    const attachments = await Promise.all(roles.map(other => list(other.name)));
    const claimed = new Set(attachments.flat().map(skill => skill.path));
    let name = slug + "-role";
    for (let suffix = 2; claimed.has(join(privateDir, name, "SKILL.md")); suffix++) {
      name = slug + "-" + suffix + "-role";
    }
    const dir = join(privateDir, name);
    const path = join(dir, "SKILL.md");
    for (const folder of [privateDir, dir]) {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      if (!(await lstat(folder)).isDirectory()) throw new Error("Unsafe personal skill directory");
    }
    const description = `Personal role instructions for the ${role.name} bot. Read first on every task.`;
    const intro = role.description.trim().replace(/\s+/g, " ") || `You are the owner’s ${role.name}.`;
    const rules = shippedRules();
    const body = `---
name: ${name}
description: ${JSON.stringify(description)}
---

# ${role.name} role instructions

${intro}

## Working rules

- Follow the attached house-rules skill and stay within the assigned task.
- Verify your work and report any remaining gaps.

## Resources to read when needed

- Team commands: the crystalbot-team skill, or bb team --help
`;
    try { await writeFile(path, body, { flag: "wx", mode: 0o600 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !(await lstat(path)).isFile()) throw error;
    }
    const skills = [await readSkill(path)];
    if (rules) await readSkill(rules).then(s => skills.push(s), e => bb.log.warn(`Could not attach shared rules: ${String(e)}`));
    await kv.set(key(role.name), skills);
    bb.rpc.experimental_invalidate(["role-skills", key(role.name)]);
  }

  function remove(role: string, name: string, expectedRoleId: string): Promise<boolean> {
    return edit(role, expectedRoleId, async skills => {
      const next = skills.filter((skill) => skill.name !== name.toLowerCase());
      if (next.length === skills.length) return false;
      if (next.length) await kv.set(key(role), next);
      else await kv.delete(key(role));
      bb.rpc.experimental_invalidate(["role-skills", `role-skills:${role.toLocaleLowerCase()}`]);
      return true;
    });
  }

  /**
   * Steer the active turn when supported. Other providers can queue the notice.
   */
  async function notifyThread(threadId: string, role: string): Promise<boolean> {
    try {
      const skills = await list(role);
      if (!skills.length) return false;
      const blocks = await skillsBlock(role, skills);
      const text = `You're now on the team as the ${role}. No reply needed; just keep these in mind for your next task.\n\n${blocks}`;
      await bb.sdk.threads.send({ threadId, mode: "steer-if-supported", input: [{ type: "text", text, mentions: [], visibility: "agent-only" }] });
      return true;
    } catch (error) {
      try {
        bb.log.warn(`Couldn't tell ${threadId} about its ${role} skills: ${String(error)}`);
      } catch {
        // Ignore stale plugin handle during reload or shutdown.
      }
      return false;
    }
  }

  return { list, initialize, add, remove, notifyThread, block: async (role: string) => skillsBlock(role, await list(role)) };
}

export type RoleSkills = ReturnType<typeof createRoleSkills>;
