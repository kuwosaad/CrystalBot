import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { projectRouting } from "../routing/provider-permission";
import { TeamError } from "../team/team-store";

export type Assignment = { providerId: string; model?: string; reasoningLevel?: string };

const NOT_READY: Record<string, string> = {
  unauthenticated: "signed out",
  expired: "sign-in expired",
  not_installed: "not installed",
  unsupported_version: "needs an update",
};

/** Where the work will run and which chat asked for it. An environment already names its machine. */
export type Target = { projectId?: string; environmentId?: string; askedBy?: string | null };

/**
 * Who does assigned work when neither the request nor the bot names a provider or model.
 * Uses BB's own provider status, which covers sign-in but not usage limits. Null leaves the choice
 * to BB: its project default is ready, or BB can't say which provider is or where the work will run.
 */
export async function automaticAssignment(bb: BbPluginApi, { projectId, environmentId, askedBy }: Target = {}): Promise<Assignment | null> {
  let routing: { environmentId: string } | { hostId: string } | undefined;
  try { routing = environmentId ? { environmentId } : projectId ? await projectRouting(bb, projectId) : undefined; }
  catch { return null; }
  const [listed, states] = await Promise.all([
    Promise.resolve().then(() => bb.sdk.providers.list(routing)).catch(() => null),
    Promise.resolve().then(() => bb.sdk.system.providerStates(routing)).catch(() => null),
  ]);
  if (!listed || !states) return null;
  const status = new Map(states.providers.map(state => [state.providerId, state.status as string]));
  const providers = listed.map(({ id, displayName, available }) =>
    ({ id, name: displayName ?? id, status: available === false ? "not_installed" : status.get(id) ?? "unknown" }));
  const ready = providers.filter(provider => provider.status === "ready").map(provider => provider.id);
  if (ready.length) {
    const own = projectId ? await Promise.resolve().then(() => bb.sdk.projects.defaultExecutionOptions({ projectId })).catch(() => null) : null;
    if (own && ready.includes(own.providerId)) return null;
    // A new install has no project default yet. Stay with the provider the user is already talking to.
    const chat = askedBy ? await Promise.resolve().then(() => bb.sdk.threads.get({ threadId: askedBy })).catch(() => null) : null;
    return { providerId: chat && ready.includes(chat.providerId) ? chat.providerId : ready[0] };
  }
  if (providers.some(provider => !NOT_READY[provider.status])) return null;
  const why = providers.filter(provider => provider.status !== "not_installed").map(provider => `${provider.name}: ${NOT_READY[provider.status]}`);
  throw new TeamError(`No AI provider is ready${why.length ? ` (${why.join(", ")})` : ""}.`, "no_ready_provider", "Set one up in Settings → Providers, then try again.");
}
