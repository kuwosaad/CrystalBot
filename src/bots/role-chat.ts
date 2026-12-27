import { defineRpcContract } from "@get-bb/plugin-sdk";
import type { NewThreadRequest } from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import { TEAM_NAME_MAX } from "../team/team";
import { permissionMode } from "../routing/provider-permission";

export const ROLE_CHAT_PATH = "new-bot-chat";

// The SDK exports NewThreadRequest as a type. Keep the wire schema compatible
// with it so the server can forward the host composer's selections unchanged.
const workspace = z.discriminatedUnion("type", [
  z.object({ type: z.literal("personal") }),
  z.object({ type: z.literal("managed-worktree"), baseBranch: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("default") }),
    z.object({ kind: z.literal("named"), name: z.string() }),
  ]) }),
  z.object({ type: z.literal("unmanaged"), path: z.string().nullable(), branch: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("existing"), name: z.string() }),
    z.object({ kind: z.literal("new"), baseBranch: z.string() }),
  ]).optional() }),
]);
const environment = z.discriminatedUnion("type", [
  z.object({ type: z.literal("project-default") }),
  z.object({ type: z.literal("reuse"), environmentId: z.string() }),
  z.object({ type: z.literal("host"), hostId: z.string().optional(), workspace }),
  z.object({ type: z.literal("provider"), environmentProviderId: z.string(), inputs: z.json(), machine: z.discriminatedUnion("type", [
    z.object({ type: z.literal("existing"), hostId: z.string() }),
    z.object({ type: z.literal("new"), machineProviderId: z.string(), inputs: z.json() }),
  ]).optional() }),
]);

const label = z.string();
const resource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("thread"), label, threadId: z.string(), projectId: z.string().optional() }),
  z.object({ kind: z.literal("project"), label, projectId: z.string() }),
  z.object({ kind: z.literal("section"), label, sectionId: z.string() }),
  z.object({ kind: z.literal("path"), label, path: z.string(), entryKind: z.enum(["file", "directory"]), source: z.enum(["workspace", "thread-storage"]) }),
  z.object({ kind: z.literal("command"), label, name: z.string(), argumentHint: z.string().nullable(), origin: z.enum(["builtin", "project", "user"]), source: z.enum(["command", "skill"]), trigger: z.enum(["/", "$"]) }),
  z.object({ kind: z.literal("plugin"), label, itemId: z.string(), pluginId: z.string(), icon: z.string().nullish() }),
  z.object({ kind: z.literal("attachment"), label, path: z.string() }),
]);
const visibility = z.literal("agent-only").optional();
const local = { path: z.string(), hostId: z.string().optional(), sourceProjectId: z.string().optional(), visibility };
const promptInput = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string(), visibility, mentions: z.array(z.object({ start: z.number(), end: z.number(), resource })) }),
  z.object({ type: z.literal("image"), url: z.string(), visibility }),
  z.object({ type: z.literal("localImage"), ...local }),
  z.object({ type: z.literal("localFile"), ...local, name: z.string().optional(), mimeType: z.string().optional(), sizeBytes: z.number().optional() }),
]);
const source = z.enum(["explicit", "client-preference"]).optional();
export const newThreadRequest = z.object({
  projectId: z.string().min(1),
  providerId: z.string().min(1),
  model: z.string().min(1),
  // BB can omit reasoning for a provider that has no selected level yet.
  reasoningLevel: z.string().optional(),
  permissionMode,
  serviceTier: z.string().optional(),
  sessionOptions: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(),
  executionInputSources: z.object({ providerId: source, model: source, reasoningLevel: source, permissionMode: source, serviceTier: source }),
  environment,
  input: z.array(promptInput).min(1),
  sendAt: z.number().optional(),
}).strict() satisfies z.ZodType<Omit<NewThreadRequest, "reasoningLevel"> & Partial<Pick<NewThreadRequest, "reasoningLevel">>>;

/**
 * Which harnesses this machine can run. The app's provider list marks every
 * registered harness available even when its program isn't installed; bb's
 * machine-scoped list (what `bb provider list` shows) leaves those out.
 */
export const harnessAvailabilityContract = defineRpcContract({
  installedHarnesses: {
    input: z.null(),
    output: z.object({ ids: z.array(z.string().max(200)).max(200) }).strict(),
    tags: () => ["installed-harnesses"],
  },
});

export const roleChatContract = defineRpcContract({
  startRoleChat: {
    // "main" starts the bot's main chat (rejected with the existing one when it has one);
    // "task" (the default, and what older clients send) starts an independent task chat.
    input: z.object({ role: z.string().min(1).max(TEAM_NAME_MAX), request: newThreadRequest, kind: z.enum(["main", "task"]).optional() }).strict(),
    output: z.object({ threadId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), role: z.string(), kind: z.enum(["main", "task"]) }).strict(),
  },
});
