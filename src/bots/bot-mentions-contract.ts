import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { MAX_TEAM_ROLES, roleIdentity, type RoleRecord } from "../team/team";

export const BOT_MENTION_PROVIDER = "bots";
export const MAX_MENTION_ICON_SLOTS = 64;
export const MENTION_ICON_PREFIX = "hotz-bot-mention-";
export const MENTION_ICON_FALLBACK = "hotz-bot-mention-fallback";
export const MAX_FORWARD_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const MAX_FORWARD_ATTACHMENTS = 10;

export function mentionIconName(slot: number): string {
  return `${MENTION_ICON_PREFIX}${slot}`;
}

const roleId = z.string().uuid();
type BotIdentity = Pick<RoleRecord, "name" | "createdAt" | "roleId">;

export function botMentionId(role: BotIdentity) {
  return encodeURIComponent(role.name) + ":" + roleIdentity(role);
}

export function parseBotMentionId(id: string): { name: string; identity?: string } | null {
  // Already saved BB drafts used URI-encoded names alone.
  const [encoded, stamp, ...extra] = id.split(":");
  if (!encoded || extra.length || (stamp !== undefined && !/^\d+$/.test(stamp) && !roleId.safeParse(stamp).success)) return null;
  try {
    return { name: decodeURIComponent(encoded), ...(stamp === undefined ? {} : { identity: stamp }) };
  } catch {
    return null;
  }
}

export function matchingBots<T extends Pick<RoleRecord, "name" | "displayName" | "description">>(roles: readonly T[], query: string): T[] {
  const q = query.trim().toLocaleLowerCase();
  const rank = (role: T) => {
    if (!q || q === "bots") return 0;
    const names = [role.displayName || role.name, role.name].map(name => name.toLocaleLowerCase());
    if (names.includes(q)) return 0;
    if (names.some(name => name.startsWith(q))) return 1;
    if (names.some(name => name.includes(q))) return 2;
    return role.description.toLocaleLowerCase().includes(q) ? 3 : 4;
  };
  const ranked = roles.map(role => ({ role, rank: rank(role) }));
  const best = ranked.some(row => row.rank < 3) ? 2 : 3;
  return ranked.filter(row => row.rank <= best)
    .sort((a, b) => a.rank - b.rank || (a.role.displayName || a.role.name).localeCompare(b.role.displayName || b.role.name))
    .map(row => row.role);
}

export const botMentionAttachmentSummary = z.object({
  mode: z.enum(["text-only", "submitted", "forwarded", "partial", "blocked", "delivery-failed"]),
  forwarded: z.array(z.string().max(200)).max(20),
  skipped: z.array(z.object({
    name: z.string().max(200),
    reason: z.string().max(200),
  }).strict()).max(20),
}).strict();
export type BotMentionAttachmentSummary = z.infer<typeof botMentionAttachmentSummary>;

export const botMentionResult = z.object({
  requestId: z.string(),
  role: z.string(),
  label: z.string().optional(),
  threadId: z.string().nullable(),
  state: z.enum(["starting", "started", "failed"]),
  reason: z.string().max(240).optional(),
  attachments: botMentionAttachmentSummary.optional(),
  privateHandoff: z.boolean().optional(),
  privacyUnavailable: z.literal(true).optional(),
  unknownRole: z.literal(true).optional(),
  dismissed: z.boolean().optional(),
});
export type BotMentionResult = z.infer<typeof botMentionResult>;

// Limit by messages, so an error on the first bot of a group is still visible.
export function recentMentionResults(results: BotMentionResult[]) {
  const requests = new Set<string>();
  for (let i = results.length - 1; i >= 0 && requests.size < 4; i--) requests.add(results[i].requestId);
  return results.filter(result => requests.has(result.requestId));
}

export const mentionAttachmentGrant = z.object({
  role: z.string().min(1).max(80),
  path: z.string().min(1).max(500),
  name: z.string().max(200).optional(),
}).strict();
export type MentionAttachmentGrant = z.infer<typeof mentionAttachmentGrant>;

export const pendingMentionAttachment = z.object({
  type: z.enum(["localImage", "localFile", "image"]),
  path: z.string().min(1).max(500),
  name: z.string().min(1).max(200),
  mimeType: z.string().max(120).optional(),
  sizeBytes: z.number().optional(),
  issue: z.string().max(200).optional(),
}).strict();
export type PendingMentionAttachment = z.infer<typeof pendingMentionAttachment>;

export const pendingMentionConfirmation = z.object({
  requestId: z.string().min(1).max(128),
  projectId: z.string().min(1).max(128),
  snippet: z.string().max(160),
  roles: z.array(z.string().min(1).max(80)).max(MAX_TEAM_ROLES),
  blockedRoles: z.array(z.string().min(1).max(80)).max(MAX_TEAM_ROLES),
  attachments: z.array(pendingMentionAttachment).max(30),
  createdAt: z.number(),
  expiresAt: z.number(),
}).strict();
export type PendingMentionConfirmation = z.infer<typeof pendingMentionConfirmation>;

const mentionSource = z.union([
  z.object({ threadId: z.string().min(1).max(128) }).strict(),
  z.object({ draftRole: z.string().min(1).max(40) }).strict(),
]);
export type BotMentionSource = z.infer<typeof mentionSource>;

export const botMentionsContract = defineRpcContract({
  botMentionChoices: {
    input: mentionSource,
    output: z.array(z.object({ name: z.string(), identity: z.string(), icon: z.string() }).strict()).max(MAX_TEAM_ROLES),
    tags: () => ["team-roles", "team-names", "team-lineage", "simple-mode", "bot-mention-icons", "mentions-companion"],
  },
  botMentionResults: {
    input: z.object({ threadId: z.string().min(1) }).strict(),
    output: z.array(botMentionResult),
    tags: ({ threadId }) => [`bot-mentions:${threadId}`, "team-roles", "team-names", "team-lineage", "child-privacy"],
  },
  dismissBotMention: {
    input: z.object({ threadId: z.string().min(1), requestId: z.string(), role: z.string() }).strict(),
    output: z.null(),
  },
  botMentionIconSlots: {
    input: z.null(),
    output: z.record(z.string(), z.string()),
    tags: () => ["team-roles", "bot-mention-icons"],
  },
  getMentionAttachmentPolicy: {
    input: z.object({ threadId: z.string().min(1) }).strict(),
    output: z.object({
      allowed: z.boolean(),
      reason: z.string().max(240).optional(),
      maxBytes: z.number(),
      maxFiles: z.number(),
      blockedRoles: z.array(z.string().max(80)).max(64),
    }).strict(),
    tags: ({ threadId }) => [`bot-mentions-policy:${threadId}`, "team-roles"],
  },
  pendingMentionConfirmations: {
    input: z.object({ threadId: z.string().min(1) }).strict(),
    output: z.array(pendingMentionConfirmation),
    tags: ({ threadId }) => [`bot-mentions-pending:${threadId}`],
  },
  confirmMentionDispatch: {
    input: z.object({
      threadId: z.string().min(1),
      requestId: z.string().min(1).max(128),
      grants: z.array(mentionAttachmentGrant).max(MAX_TEAM_ROLES * MAX_FORWARD_ATTACHMENTS).refine(grants => {
        const counts = new Map<string, number>();
        for (const { role } of grants) {
          const count = (counts.get(role) ?? 0) + 1;
          if (count > MAX_FORWARD_ATTACHMENTS) return false;
          counts.set(role, count);
        }
        return true;
      }, "Too many files for one bot."),
    }).strict(),
    output: z.object({
      startedCount: z.number(),
      blockedReason: z.string().max(240).optional(),
    }).strict(),
  },
  cancelMentionDispatch: {
    input: z.object({
      threadId: z.string().min(1),
      requestId: z.string().min(1).max(128),
    }).strict(),
    output: z.null(),
  },
});
