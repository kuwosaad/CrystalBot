import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const permissionMode = z.enum(["accept-edits", "auto", "full"]);
export type PermissionMode = z.infer<typeof permissionMode>;
export const permissionModeLabel: Record<PermissionMode, string> = {
  "accept-edits": "Accept edits",
  auto: "Approve for me",
  full: "Full access",
};

export function preferredPermissionMode(
  _providerId: string,
  supported: readonly PermissionMode[],
  requested?: PermissionMode,
) {
  if (requested && supported.includes(requested)) return requested;
  if (!requested && supported.includes("auto")) return "auto";
  return permissionMode.options.find((mode) => mode !== "full" && supported.includes(mode));
}

export async function resolveProviderPermission(
  bb: BbPluginApi,
  providerId: string,
  requested: PermissionMode | undefined,
  routing?: Parameters<BbPluginApi["sdk"]["providers"]["list"]>[0],
): Promise<PermissionMode> {
  const provider = (await bb.sdk.providers.list(routing)).find(({ id }) => id === providerId);
  const supported = provider?.capabilities.permissionModes ?? [];
  const fallback = preferredPermissionMode(providerId, supported, requested);
  if (fallback) return fallback;
  if (providerId === "pi" && requested !== "full" && supported.length === 1 && supported[0] === "full") {
    throw new Error("Pi requires Full access. Explicitly select Full or start a new Pi chat.");
  }
  throw new Error(`Couldn't find a permission mode for ${provider?.displayName ?? providerId} on this machine.`);
}


/** The machine a project's work runs on, or undefined for BB's main one. Throws when BB can't look the project up. */
export async function projectRouting(bb: BbPluginApi, projectId: string) {
  const project = await bb.sdk.projects.get({ projectId });
  const hostId = project.sources.find((source) => source.isDefault)?.hostId;
  return hostId ? { hostId } : undefined;
}

export const projectPermissionRouting = (bb: BbPluginApi, projectId: string) => projectRouting(bb, projectId).catch(() => undefined);

export function composerPermissionRouting(environment: Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0]["environment"]) {
  if (environment.type === "reuse") return { environmentId: environment.environmentId };
  const hostId = environment.type === "host" ? environment.hostId
    : environment.type === "provider" && environment.machine?.type === "existing" ? environment.machine.hostId : undefined;
  return hostId ? { hostId } : undefined;
}
