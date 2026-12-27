import type { TeamStore } from "../team/team-store";

// The pipeline owns the prompt and provider. Only attach the team identity.
export async function placeReviewer(team: TeamStore, id: string, writer: string,
  isPublic: (id: string) => Promise<boolean>, isPrivate: (role: { name: string; titanPrivate?: boolean }) => Promise<boolean>) {
  if (id === writer) throw new Error("A writer cannot review its own work.");
  const role = await team.findRole("Reviewer");
  if (!role || role.isCoordinator || await isPrivate(role) || !await isPublic(writer) || !await isPublic(id)) return;
  const owner = await team.placementFor(writer);
  if (owner?.kind !== "agent" || owner.agent === role.name) return;
  const source = await team.findRole(owner.agent);
  if (!source || await isPrivate(source)) return;
  await team.assign(id, role.name, { create: false, spawned: true });
  await team.markTask(id, { role: role.name, origin: writer, createdAt: Date.now() }, "team");
}
