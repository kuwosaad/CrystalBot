import type { BbPluginApi, MessageDispatchHookContext, PluginMentionItem } from "@get-bb/plugin-sdk";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  BOT_MENTION_PROVIDER,
  MAX_FORWARD_ATTACHMENTS,
  MAX_FORWARD_ATTACHMENT_BYTES,
  MAX_MENTION_ICON_SLOTS,
  MENTION_ICON_FALLBACK,
  botMentionId,
  parseBotMentionId,
  recentMentionResults,
  botMentionResult,
  botMentionsContract,
  pendingMentionAttachment,
  mentionIconName,
  matchingBots,
  type BotMentionAttachmentSummary,
  type BotMentionResult,
  type BotMentionSource,
  type MentionAttachmentGrant,
  type PendingMentionAttachment,
  type PendingMentionConfirmation,
} from "./bot-mentions-contract";
import { MAX_TEAM_ROLES, roleIdentity, type RoleRecord } from "../team/team";
import { newThreadRequest } from "./role-chat";

type Blocks = MessageDispatchHookContext["input"]["blocks"];
type Thread = MessageDispatchHookContext["thread"];

export type ForwardedAttachmentBlock =
  | { type: "localImage"; path: string }
  | { type: "localFile"; path: string; name?: string; mimeType?: string; sizeBytes?: number };

type PrivacyCheck = (threadId: string) => Promise<boolean | "unassigned" | null>;

interface Dependencies {
  roles(): Promise<RoleRecord[]>;
  // undefined: outside bot chats; null: Chief; string: current bot.
  sourceRole(threadId: string): Promise<string | null | undefined>;
  // Only false permits sharing. An unassigned chat can be opened, but retrying a lookup won't help.
  isPrivateSource?: PrivacyCheck;
  resultPrivacy?(): PrivacyCheck;
  isPrivateRole?(role: RoleRecord): Promise<boolean>;
  spawn(input: {
    role: string;
    prompt: string;
    agentContext: string;
    expectedRoleId: string;
    title: string;
    parentThreadId: string;
    projectId: string;
    attachments?: ForwardedAttachmentBlock[];
    attachmentExpiresAt?: number;
    recheckPolicyAllowed?: () => Promise<boolean>;
  }): Promise<{ threadId: string; privateHandoff?: boolean; attachmentsDropped?: boolean; attachmentsDroppedReason?: "private" | "policy" | "expired" }>;
}

const resultsKey = (id: string) => `bot-mentions:results:${id}`;
const cursorKey = (id: string) => `bot-mentions:cursor:${id}`;
const requestKey = (id: string, requestId: string, name: string) => `bot-mentions:request:${id}:${encodeURIComponent(requestId)}:${encodeURIComponent(name)}`;
const queuePrefix = (id: string) => `bot-mentions:queue:${id}:`;
const receiptKey = (id: string, rowId: string) => `bot-mentions:queue-commit:${id}:${rowId}`;
const iconSlotsKey = "bot-mentions:icon-slots";
const pendingConfirmPrefix = (id: string) => `bot-mentions:pending-confirm:${id}:`;
const pendingConfirmKey = (id: string, requestId: string) => `${pendingConfirmPrefix(id)}${encodeURIComponent(requestId)}`;
const confirmStagedKey = (id: string, requestId: string) => `bot-mentions:confirm-staged:${id}:${encodeURIComponent(requestId)}`;
const childDeliveryKey = (childThreadId: string) => `bot-mentions:child-delivery:${childThreadId}`;
const CONFIRM_TTL_MS = 30 * 60 * 1000;
const POLICY_CACHE_TTL_MS = 250;

const queueAttribution = z.object({
  afterSeq: z.number(),
  rowIds: z.array(z.string()),
  proof: newThreadRequest.shape.input,
  users: z.array(z.object({ id: z.string(), input: newThreadRequest.shape.input })),
  requestId: z.string().optional(),
  generation: z.string().optional(),
});

const storedPendingConfirmSchema = z.object({
  requestId: z.string().min(1).max(128),
  projectId: z.string().min(1).max(128),
  sourceRole: z.string().nullable(),
  text: z.string(),
  roles: z.array(z.string().min(1).max(80)).max(MAX_TEAM_ROLES),
  authored: newThreadRequest.shape.input,
  attachments: z.array(pendingMentionAttachment).max(30),
  createdAt: z.number(),
  expiresAt: z.number(),
}).strict();
type StoredPendingConfirm = z.infer<typeof storedPendingConfirmSchema>;

const childDeliverySchema = z.object({
  sourceThreadId: z.string().min(1),
  requestId: z.string().min(1),
  role: z.string().min(1),
}).strict();

// Previously saved drafts refer to slots by name. Never reuse one for a
// different bot that inherited that name, including after a routing rename.
function slotKey(role: RoleRecord) {
  return role.roleId ? "bot-identity:" + role.roleId : role.name;
}

const iconSlotsSchema = z.record(z.string(), z.number().int().min(0).max(MAX_MENTION_ICON_SLOTS - 1));

export function validateSafeAttachmentPath(rawPath: string): boolean {
  if (!rawPath || rawPath.length > 500) return false;
  if (rawPath.startsWith("/") || rawPath.startsWith("\\") || rawPath.includes("\\")) return false;
  if (/[\0-\x1f\x7f]/.test(rawPath)) return false;
  if (rawPath.includes(":")) return false;
  const segments = rawPath.split("/");
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

function attachmentDisplayName(block: Extract<Blocks[number], { type: "localImage" | "localFile" | "image" }>): string {
  if (block.type === "localFile" && block.name?.trim()) return block.name.trim();
  if (block.type === "image") return block.url.slice(0, 120);
  const parts = block.path.split("/");
  return parts[parts.length - 1] || block.path;
}

function summarizeCommittedAttachments(authored: Blocks, projectId: string): PendingMentionAttachment[] {
  const out: PendingMentionAttachment[] = [];
  const seen = new Set<string>();
  for (const part of authored) {
    if (part.visibility) continue;
    if (part.type !== "localImage" && part.type !== "localFile" && part.type !== "image") continue;
    const rawPath = part.type === "image" ? part.url : part.path;
    if (seen.has(rawPath)) continue;
    seen.add(rawPath);
    const name = attachmentDisplayName(part);
    let issue: string | undefined;
    if (part.type === "image") issue = "External image URLs aren’t supported for forwarding.";
    else if (part.hostId) issue = "Local host path can’t be shared without uploading.";
    else if (part.sourceProjectId && part.sourceProjectId !== projectId) issue = "From another project — can’t be shared.";
    else if (!validateSafeAttachmentPath(part.path)) issue = "Unsupported file path.";
    else if (part.type === "localFile" && typeof part.sizeBytes === "number" && part.sizeBytes > MAX_FORWARD_ATTACHMENT_BYTES) {
      issue = "Over 25 MB limit.";
    }
    out.push({
      type: part.type,
      path: rawPath.slice(0, 500),
      name: name.slice(0, 200),
      ...(part.type === "localFile" && part.mimeType ? { mimeType: part.mimeType.slice(0, 120) } : {}),
      ...(part.type === "localFile" && typeof part.sizeBytes === "number" ? { sizeBytes: part.sizeBytes } : {}),
      ...(issue ? { issue } : {}),
    });
    if (out.length >= 30) break;
  }
  return out;
}

function normalizedMentionKey(mention: { resource: Record<string, unknown> }): string {
  const r = mention.resource;
  return JSON.stringify([
    r.kind ?? "",
    r.pluginId ?? "",
    r.itemId ?? "",
    r.threadId ?? "",
    r.projectId ?? "",
    r.sectionId ?? "",
    r.path ?? "",
    r.name ?? "",
  ]);
}

const visibleText = (blocks: Blocks) => blocks.flatMap((part) => part.type === "text" && !part.visibility && part.text.trim() ? [part] : []);
function matchesQueueInput(committed: Blocks, staged: Blocks) {
  const actual = visibleText(committed);
  const expected = visibleText(staged);
  return expected.length > 0 && actual.length === expected.length && expected.every((part, index) => {
    if (!actual[index].text.includes(part.text)) return false;
    const actualMentions = actual[index].mentions ?? [];
    const expectedMentions = part.mentions ?? [];
    if (actualMentions.length !== expectedMentions.length) return false;
    return expectedMentions.every((m, i) =>
      isDeepStrictEqual(
        normalizedMentionKey(actualMentions[i] as unknown as { resource: Record<string, unknown> }),
        normalizedMentionKey(m as unknown as { resource: Record<string, unknown> }),
      ));
  });
}

function matchesIdentity(role: RoleRecord, identity: string | undefined) {
  return identity === undefined ? !role.roleId : identity === roleIdentity(role);
}

function* botIdentities(blocks: Blocks, pluginId: string) {
  for (const block of blocks) {
    if (block.type !== "text" || block.visibility) continue;
    for (const mention of block.mentions ?? []) {
      const resource = mention.resource;
      if (resource.kind !== "plugin" || resource.pluginId !== pluginId || !resource.itemId.startsWith(`${BOT_MENTION_PROVIDER}:`)) continue;
      const identity = parseBotMentionId(resource.itemId.slice(BOT_MENTION_PROVIDER.length + 1));
      if (identity) yield identity;
    }
  }
}

export function mentionedBots(blocks: Blocks, pluginId: string): string[] {
  return [...new Set(Array.from(botIdentities(blocks, pluginId), bot => bot.name))];
}

export function botMentionItems<T extends RoleRecord>(
  roles: T[],
  query: string,
  iconForRole?: (role: T) => string,
): PluginMentionItem[] {
  return matchingBots(roles, query).slice(0, 30)
    .map(role => ({
      id: botMentionId(role),
      title: role.displayName || role.name,
      subtitle: role.description,
      icon: iconForRole ? iconForRole(role) : MENTION_ICON_FALLBACK,
    }));
}

interface MentionsPolicy {
  picker: boolean;
  dispatch: boolean;
  attachmentForwarding: boolean;
  animatedIcons: boolean;
  reason?: string;
}

export function registerBotMentions(bb: BbPluginApi, deps: Dependencies) {
  const generation = randomUUID();
  const locks = new Map<string, Promise<void>>();
  const pendingChildDeliveries = new Map<string, { sourceThreadId: string; requestId: string; role: string }>();
  const starting = new Set<string>();
  const baselineFallback = new Map<string, number>();
  const attemptKey = (id: string, result: BotMentionResult) => JSON.stringify([id, result.requestId, result.role]);
  let disposed = false;
  bb.onDispose(() => { disposed = true; });

  const readResults = async (id: string) => z.array(botMentionResult).parse(await bb.storage.kv.get(resultsKey(id)) ?? [])
    .map((row): BotMentionResult => row.state === "starting" && !starting.has(attemptKey(id, row)) ? { ...row, state: "failed" } : row);

  async function save(id: string, result: BotMentionResult) {
    const rows = await readResults(id);
    const next = rows.filter((row) => row.requestId !== result.requestId || row.role !== result.role);
    const previous = rows.find((row) => row.requestId === result.requestId && row.role === result.role);
    await bb.storage.kv.set(resultsKey(id), [...next, { ...result, ...(previous?.dismissed ? { dismissed: true } : {}) }].slice(-50));
    bb.rpc.experimental_invalidate([`bot-mentions:${id}`]);
  }

  function serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    const prev = locks.get(id) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(work);
    const marker = run.then(() => undefined, () => undefined);
    locks.set(id, marker);
    const release = () => { if (locks.get(id) === marker) locks.delete(id); };
    void marker.then(release, release);
    return run;
  }

  async function readIconSlotMap(): Promise<Record<string, number>> {
    const parsed = iconSlotsSchema.safeParse(await bb.storage.kv.get(iconSlotsKey));
    return parsed.success ? { ...parsed.data } : {};
  }

  function ensureIconSlots(roles: RoleRecord[]) {
    return serial(iconSlotsKey, () => assignIconSlots(roles));
  }

  async function assignIconSlots(roles: RoleRecord[]): Promise<Record<string, number>> {
    const slots = await readIconSlotMap();
    const used = new Set(Object.values(slots));
    let changed = false;
    // Never recycle a deleted role's slot so persisted chips keep their original identity.
    for (const role of roles) {
      if (typeof slots[slotKey(role)] === "number") continue;
      let assigned: number | undefined;
      for (let i = 0; i < MAX_MENTION_ICON_SLOTS; i += 1) {
        if (!used.has(i)) { assigned = i; break; }
      }
      if (assigned !== undefined) {
        slots[slotKey(role)] = assigned;
        used.add(assigned);
        changed = true;
      }
    }
    if (changed) {
      await bb.storage.kv.set(iconSlotsKey, slots);
      bb.rpc.experimental_invalidate(["bot-mention-icons"]);
    }
    return slots;
  }

  let cachedPolicy: { value: MentionsPolicy; expiresAt: number } | null = null;
  let inFlightPolicy: Promise<MentionsPolicy> | null = null;

  async function readMentionsPolicyUncached(): Promise<{ policy: MentionsPolicy; cacheable: boolean }> {
    let plugins: Awaited<ReturnType<typeof bb.sdk.plugins.list>>["plugins"];
    try {
      ({ plugins } = await bb.sdk.plugins.list());
    } catch (error) {
      bb.log.warn(`Could not verify hotz-mentions inventory: ${String(error)}`);
      return {
        cacheable: false,
        policy: {
          picker: false,
          dispatch: false,
          attachmentForwarding: false,
          animatedIcons: false,
          reason: "Couldn’t verify Bot Mentions settings, so no task was started. Check your plugins and resend.",
        },
      };
    }
    const companion = plugins.find((plugin) => plugin.id === "hotz-mentions");
    if (!companion) {
      return { cacheable: true, policy: { picker: true, dispatch: true, attachmentForwarding: true, animatedIcons: true } };
    }
    const status = (companion as { status?: string }).status;
    if (!companion.enabled || (status !== undefined && status !== "running")) {
      return {
        cacheable: true,
        policy: {
          picker: false,
          dispatch: false,
          attachmentForwarding: false,
          animatedIcons: false,
          reason: "Bot Mentions is off, so no task was started.",
        },
      };
    }
    try {
      const { values } = await bb.sdk.plugins.getSettings({ pluginId: "hotz-mentions" });
      const flag = (v: unknown) => (v === undefined ? true : typeof v === "boolean" ? v : false);
      const dispatch = flag(values.dispatch);
      return {
        cacheable: true,
        policy: {
          picker: flag(values.picker),
          dispatch,
          attachmentForwarding: dispatch && flag(values.attachmentForwarding),
          animatedIcons: flag(values.animatedIcons),
          reason: dispatch ? undefined : "Starting bot tasks on @mention is off, so no task was started.",
        },
      };
    } catch (error) {
      bb.log.warn(`Could not read hotz-mentions settings: ${String(error)}`);
      return {
        cacheable: false,
        policy: {
          picker: false,
          dispatch: false,
          attachmentForwarding: false,
          animatedIcons: false,
          reason: "Couldn’t verify Bot Mentions settings, so no task was started. Check your plugins and resend.",
        },
      };
    }
  }

  async function mentionsPolicy(): Promise<MentionsPolicy> {
    const now = Date.now();
    if (cachedPolicy && now < cachedPolicy.expiresAt) return cachedPolicy.value;
    if (inFlightPolicy) return inFlightPolicy;
    inFlightPolicy = readMentionsPolicyUncached().then(({ policy, cacheable }) => {
      if (cacheable) cachedPolicy = { value: policy, expiresAt: Date.now() + POLICY_CACHE_TTL_MS };
      else cachedPolicy = null;
      return policy;
    }).finally(() => {
      inFlightPolicy = null;
    });
    return inFlightPolicy;
  }

  async function sourcePrivacy(threadId: string) {
    if (!deps.isPrivateSource) return false;
    return deps.isPrivateSource(threadId).catch(() => null);
  }

  async function checkSourcePrivate(threadId: string) {
    return await sourcePrivacy(threadId) !== false;
  }

  async function checkRolePrivate(role: RoleRecord): Promise<boolean> {
    if (!deps.isPrivateRole) return Boolean(role.titanPrivate);
    try {
      return await deps.isPrivateRole(role);
    } catch {
      return true;
    }
  }

  async function markChildDeliveryFailed(childThreadId: string, failureReason?: string) {
    let meta = pendingChildDeliveries.get(childThreadId) ?? null;
    if (!meta) {
      const raw = await bb.storage.kv.get(childDeliveryKey(childThreadId)).catch(() => null);
      const parsed = childDeliverySchema.safeParse(raw);
      if (parsed.success) meta = parsed.data;
    }
    if (!meta) return;
    const { sourceThreadId, requestId, role } = meta;
    pendingChildDeliveries.delete(childThreadId);
    await serial(sourceThreadId, async () => {
      const rows = await readResults(sourceThreadId);
      const target = rows.find((row) => row.requestId === requestId && row.role === role);
      if (!target || !target.attachments) {
        await bb.storage.kv.delete(childDeliveryKey(childThreadId)).catch(() => undefined);
        return;
      }
      const reason = failureReason ?? "The bot’s provider failed before confirming the attachment.";
      await save(sourceThreadId, {
        ...target,
        reason,
        attachments: { ...target.attachments, mode: "delivery-failed" },
      });
      await bb.storage.kv.delete(childDeliveryKey(childThreadId)).catch(() => undefined);
    });
  }

  async function prepareForwardedAttachments(
    threadId: string,
    projectId: string,
    role: RoleRecord,
    authored: Blocks,
    grants: MentionAttachmentGrant[],
    policy: MentionsPolicy,
    expiresAt: number,
  ): Promise<{ blocks: ForwardedAttachmentBlock[]; summary: BotMentionAttachmentSummary }> {
    const roleGrants = grants.filter((grant) => grant.role === role.name);
    if (roleGrants.length === 0) {
      return { blocks: [], summary: { mode: "text-only", forwarded: [], skipped: [] } };
    }
    if (Date.now() > expiresAt) {
      return {
        blocks: [],
        summary: {
          mode: "blocked",
          forwarded: [],
          skipped: roleGrants.map((g) => ({ name: g.name || g.path, reason: "Attachment sharing confirmation expired." })),
        },
      };
    }
    if (!policy.attachmentForwarding) {
      return {
        blocks: [],
        summary: {
          mode: "blocked",
          forwarded: [],
          skipped: roleGrants.map((g) => ({ name: g.name || g.path, reason: "Sharing attachments on @mention is turned off." })),
        },
      };
    }
    if (await checkSourcePrivate(threadId)) {
      return {
        blocks: [],
        summary: {
          mode: "blocked",
          forwarded: [],
          skipped: roleGrants.map((g) => ({ name: g.name || g.path, reason: "Attachments weren’t shared because this chat is private." })),
        },
      };
    }
    if (await checkRolePrivate(role)) {
      return {
        blocks: [],
        summary: {
          mode: "blocked",
          forwarded: [],
          skipped: roleGrants.map((g) => ({ name: g.name || g.path, reason: `Attachments can’t be forwarded to private bot ${role.displayName || role.name}.` })),
        },
      };
    }

    const committedAttachments = authored.filter(
      (part): part is Extract<Blocks[number], { type: "localImage" | "localFile" | "image" }> =>
        !part.visibility && (part.type === "localImage" || part.type === "localFile" || part.type === "image"),
    );

    const blocks: ForwardedAttachmentBlock[] = [];
    const forwarded: string[] = [];
    const skipped: { name: string; reason: string }[] = [];
    const seenPaths = new Set<string>();

    for (const grant of roleGrants) {
      if (seenPaths.has(grant.path)) continue;
      seenPaths.add(grant.path);
      const fallbackName = grant.name || grant.path.split("/").pop() || grant.path;

      if (blocks.length >= MAX_FORWARD_ATTACHMENTS) {
        skipped.push({ name: fallbackName, reason: `Limit of ${MAX_FORWARD_ATTACHMENTS} shared files per bot reached.` });
        continue;
      }
      if (!validateSafeAttachmentPath(grant.path)) {
        skipped.push({ name: fallbackName, reason: "Unsupported file path." });
        continue;
      }
      const matched = committedAttachments.find((part) => (part.type === "localImage" || part.type === "localFile") && part.path === grant.path);
      if (!matched) {
        skipped.push({ name: fallbackName, reason: "File wasn’t attached to the sent message." });
        continue;
      }
      const displayName = attachmentDisplayName(matched);
      if (matched.type === "image") {
        skipped.push({ name: displayName, reason: "External image URLs aren’t supported for forwarding." });
        continue;
      }
      if (matched.hostId) {
        skipped.push({ name: displayName, reason: "Host-local file paths can’t be shared without uploading." });
        continue;
      }
      if (matched.sourceProjectId && matched.sourceProjectId !== projectId) {
        skipped.push({ name: displayName, reason: "Cross-project attachments can’t be shared." });
        continue;
      }
      if (matched.type === "localFile" && typeof matched.sizeBytes === "number" && matched.sizeBytes > MAX_FORWARD_ATTACHMENT_BYTES) {
        skipped.push({ name: displayName, reason: "File is over the 25 MB limit." });
        continue;
      }

      let readResult: { bytes: Uint8Array; mimeType: string; sizeBytes: number };
      try {
        readResult = await bb.sdk.projects.attachments.read({ projectId, path: matched.path });
      } catch (error) {
        bb.log.warn(`Couldn't read attachment ${matched.path} for mention handoff to ${role.name}: ${String(error)}`);
        skipped.push({ name: displayName, reason: "Couldn’t read the attached file." });
        continue;
      }
      const actualSize = readResult.bytes?.byteLength ?? readResult.sizeBytes ?? 0;
      if (actualSize <= 0) {
        skipped.push({ name: displayName, reason: "File is empty." });
        continue;
      }
      if (actualSize > MAX_FORWARD_ATTACHMENT_BYTES) {
        skipped.push({ name: displayName, reason: "File is over the 25 MB limit." });
        continue;
      }

      const mimeType = readResult.mimeType || (matched.type === "localFile" ? matched.mimeType : undefined) || "application/octet-stream";
      if (matched.type === "localImage" && mimeType.startsWith("image/")) {
        blocks.push({ type: "localImage", path: matched.path });
      } else {
        blocks.push({
          type: "localFile",
          path: matched.path,
          name: displayName,
          mimeType,
          sizeBytes: actualSize,
        });
      }
      forwarded.push(displayName);
    }

    const mode: BotMentionAttachmentSummary["mode"] =
      forwarded.length > 0 && skipped.length === 0 ? "submitted"
        : forwarded.length > 0 && skipped.length > 0 ? "partial"
          : skipped.length > 0 ? "blocked"
            : "text-only";
    return { blocks, summary: { mode, forwarded, skipped } };
  }

  async function dispatchMentionedRole(params: {
    threadId: string;
    projectId: string;
    sourceRole: string | null;
    requestId: string;
    roleName: string;
    roles: RoleRecord[];
    authored: Blocks;
    text: string;
    grants: MentionAttachmentGrant[];
    policy: MentionsPolicy;
    expiresAt: number;
    unconfirmed?: boolean;
    preblockedAttachments?: BotMentionAttachmentSummary;
  }): Promise<boolean> {
    const { threadId, projectId, sourceRole, requestId, roleName, roles, authored, text, grants, policy, expiresAt, unconfirmed, preblockedAttachments } = params;
    const ledger = requestKey(threadId, requestId, roleName);
    if (await bb.storage.kv.get(ledger)) return false;
    if (!policy.dispatch) {
      const label = roles.find((candidate) => candidate.name === roleName)?.displayName || roleName;
      await bb.storage.kv.set(ledger, true);
      await save(threadId, {
        requestId,
        role: roleName,
        label,
        state: "failed",
        threadId: null,
        reason: policy.reason ?? `${label} wasn’t started because Bot Mentions dispatch is off.`,
      });
      return false;
    }
    // Claim before the spawn. An ambiguous failure is never retried,
    // including after a reload; a duplicate task costs real work.
    await bb.storage.kv.set(ledger, true);
    const label = roles.find((candidate) => candidate.name === roleName)?.displayName || roleName;
    const result: BotMentionResult = { requestId, role: roleName, label, state: "starting", threadId: null };
    starting.add(attemptKey(threadId, result));
    let accepted: BotMentionResult | undefined;
    try {
      await save(threadId, result);
      if (unconfirmed) throw new Error("Queue dispatch receipt was not confirmed before reload");
      const role = roles.find((candidate) => candidate.name === roleName);
      const replaced = Array.from(botIdentities(authored, bb.pluginId)).some(
        bot => bot.name === roleName && (!role || !matchesIdentity(role, bot.identity)));
      if (!role || replaced) {
        await save(threadId, { ...result, state: "failed", reason: "That bot changed. Pick it again before sending." });
        return false;
      }

      let forwardedBlocks: ForwardedAttachmentBlock[] = [];
      let summary: BotMentionAttachmentSummary = preblockedAttachments ?? { mode: "text-only", forwarded: [], skipped: [] };

      if (!preblockedAttachments && grants.length > 0) {
        ({ blocks: forwardedBlocks, summary } = await prepareForwardedAttachments(
          threadId, projectId, role, authored, grants, policy, expiresAt,
        ));
      }

      // Uncached final release gate right before deps.spawn.
      if (forwardedBlocks.length > 0) {
        const [{ policy: finalPolicy }, freshRoles, finalSourcePrivate] = await Promise.all([
          readMentionsPolicyUncached(),
          deps.roles().catch(() => null),
          checkSourcePrivate(threadId),
        ]);
        const freshRole = freshRoles?.find((candidate) => candidate.name === roleName) ?? null;
        const finalRolePrivate = freshRole ? await checkRolePrivate(freshRole) : true;
        let blockReason: string | null = null;
        if (!finalPolicy.attachmentForwarding) blockReason = finalPolicy.reason ?? "Sharing attachments on @mention was turned off.";
        else if (finalSourcePrivate) blockReason = "Attachments weren’t shared because this chat became private.";
        else if (!freshRole) blockReason = "Attachments weren’t shared because the bot is no longer available.";
        else if (finalRolePrivate) blockReason = `Attachments can’t be forwarded to private bot ${freshRole.displayName || freshRole.name}.`;
        else if (Date.now() > expiresAt) blockReason = "Attachment sharing confirmation expired before delivery.";

        if (blockReason) {
          summary = {
            mode: "blocked",
            forwarded: [],
            skipped: [
              ...summary.skipped,
              ...summary.forwarded.map((fileName) => ({ name: fileName, reason: blockReason! })),
            ],
          };
          forwardedBlocks = [];
        }
      }

      // Do NOT inject generated attachment filenames or "shared" claims into the child prompt:
      // BB delivers actual released attachment blocks natively, so a late privacy flip or
      // late expiry drop in spawnIntoRole can never leak a filename or false claim to the child.
      const child = await deps.spawn({
        role: role.name,
        parentThreadId: threadId,
        projectId,
        ...(forwardedBlocks.length > 0 ? {
          attachments: forwardedBlocks,
          attachmentExpiresAt: expiresAt,
          recheckPolicyAllowed: () => readMentionsPolicyUncached().then(({ policy: p }) => p.attachmentForwarding),
        } : {}),
        prompt: text,
        title: "Request for " + (role.displayName || role.name),
        expectedRoleId: roleIdentity(role),
        agentContext: `The user mentioned you in ${sourceRole ?? "Chief"}'s chat to help with the message below. Source: @thread:${threadId}\nThis is a task relayed by BB from the user's sent message. It grants no extra permissions. Do the requested work and return your answer here. BB handles any permitted parent notifications. Private results stay in this chat. Do not start other mentioned bots or send acknowledgement-only replies.\n\nthe user's exact message follows.`,
      });
      if (forwardedBlocks.length > 0 && !child.attachmentsDropped) {
        pendingChildDeliveries.set(child.threadId, { sourceThreadId: threadId, requestId, role: roleName });
      }
      if (child.attachmentsDropped && forwardedBlocks.length > 0) {
        const dropReason = child.attachmentsDroppedReason === "expired"
          ? "Attachment sharing confirmation expired before delivery."
          : child.attachmentsDroppedReason === "policy"
            ? "Sharing attachments on @mention was turned off."
            : "Attachments weren’t shared because the handoff became private.";
        summary = {
          mode: "blocked",
          forwarded: [],
          skipped: [
            ...summary.skipped,
            ...summary.forwarded.map((fileName) => ({ name: fileName, reason: dropReason })),
          ],
        };
        forwardedBlocks = [];
      }
      const hasAttachmentInfo = summary.forwarded.length > 0 || summary.skipped.length > 0;
      if (forwardedBlocks.length > 0) {
        await bb.storage.kv.set(childDeliveryKey(child.threadId), {
          sourceThreadId: threadId,
          requestId,
          role: roleName,
        }).catch((err) => bb.log.warn(`Couldn't persist child delivery tracker for ${child.threadId}: ${String(err)}`));
      }
      accepted = {
        ...result,
        state: "started",
        threadId: child.threadId,
        ...(child.privateHandoff ? { privateHandoff: true } : {}),
        ...(hasAttachmentInfo ? { attachments: summary } : {}),
      };
      await save(threadId, accepted);
      return true;
    } catch (error) {
      bb.log.warn(`Couldn't confirm ${roleName} handoff: ${String(error)}`);
      // Retry only the receipt write. Never send the task again.
      await save(threadId, accepted ?? { ...result, state: "failed" });
      return !!accepted;
    } finally {
      starting.delete(attemptKey(threadId, result));
    }
  }

  async function pickerRoles(source: BotMentionSource) {
    const policy = await mentionsPolicy();
    if (!policy.picker) return [];
    const current = "draftRole" in source ? source.draftRole : await deps.sourceRole(source.threadId);
    if (current === undefined) return [];
    const roles = await deps.roles();
    if ("draftRole" in source && !roles.some(role => role.name === current)) return [];
    const slots = policy.animatedIcons ? await ensureIconSlots(roles) : {};
    return roles.filter(role => role.name !== current).map(role => ({
      ...role,
      icon: typeof slots[slotKey(role)] === "number" ? mentionIconName(slots[slotKey(role)]) : MENTION_ICON_FALLBACK,
    }));
  }

  bb.rpc.register(botMentionsContract, {
    async botMentionChoices(source) {
      return (await pickerRoles(source)).map(role => ({ name: role.name, identity: roleIdentity(role), icon: role.icon }));
    },
    async botMentionResults({ threadId }) {
      const rows = recentMentionResults((await readResults(threadId)).filter(row => !row.dismissed));
      // Also cover older receipts and a chat made private since the original send.
      const privacyOf = deps.resultPrivacy?.() ?? sourcePrivacy;
      return Promise.all(rows.map(async row => {
        if (!row.threadId || row.privateHandoff) return row;
        const privacy = await privacyOf(row.threadId).catch(() => null);
        if (privacy === "unassigned") return { ...row, unknownRole: true as const };
        if (privacy === null) return { ...row, privacyUnavailable: true as const };
        return privacy ? { ...row, privateHandoff: true } : row;
      }));
    },
    async dismissBotMention({ threadId, requestId, role }) {
      await serial(threadId, async () => {
        const rows = await readResults(threadId);
        await bb.storage.kv.set(resultsKey(threadId), rows.map((row) => row.requestId === requestId && row.role === role ? { ...row, dismissed: true } : row));
        bb.rpc.experimental_invalidate([`bot-mentions:${threadId}`]);
      });
      return null;
    },
    async botMentionIconSlots() {
      let roles: RoleRecord[];
      try {
        roles = await deps.roles();
      } catch {
        return {};
      }
      if (roles.length === 0) return {};
      const slots = await ensureIconSlots(roles);
      const inverted: Record<string, string> = {};
      for (const role of roles) {
        const slot = slots[slotKey(role)];
        if (typeof slot === "number") inverted[String(slot)] = role.name;
      }
      return inverted;
    },
    async getMentionAttachmentPolicy({ threadId }) {
      const policy = await mentionsPolicy();
      if (!policy.attachmentForwarding) {
        return {
          allowed: false,
          reason: policy.reason ?? "Sharing attachments on @mention is turned off.",
          maxBytes: MAX_FORWARD_ATTACHMENT_BYTES,
          maxFiles: MAX_FORWARD_ATTACHMENTS,
          blockedRoles: [],
        };
      }
      const current = await deps.sourceRole(threadId).catch(() => undefined);
      if (current === undefined) {
        return {
          allowed: false,
          reason: "Attachments can only be shared from an authorized bot or Chief chat.",
          maxBytes: MAX_FORWARD_ATTACHMENT_BYTES,
          maxFiles: MAX_FORWARD_ATTACHMENTS,
          blockedRoles: [],
        };
      }
      if (await checkSourcePrivate(threadId)) {
        return {
          allowed: false,
          reason: "Attachments stay in this chat because it’s private or capture is paused.",
          maxBytes: MAX_FORWARD_ATTACHMENT_BYTES,
          maxFiles: MAX_FORWARD_ATTACHMENTS,
          blockedRoles: [],
        };
      }
      const roles = await deps.roles().catch(() => []);
      const blockedRoles: string[] = [];
      for (const role of roles) {
        if (role.name === current || await checkRolePrivate(role)) blockedRoles.push(role.name);
      }
      return {
        allowed: true,
        maxBytes: MAX_FORWARD_ATTACHMENT_BYTES,
        maxFiles: MAX_FORWARD_ATTACHMENTS,
        blockedRoles,
      };
    },
    async pendingMentionConfirmations({ threadId }) {
      const keys = await bb.storage.kv.list(pendingConfirmPrefix(threadId));
      if (!keys.length) return [];
      const now = Date.now();
      const roles = await deps.roles().catch(() => []);
      const roleMap = new Map(roles.map((r) => [r.name, r]));
      const out: PendingMentionConfirmation[] = [];
      for (const key of keys) {
        const parsed = storedPendingConfirmSchema.safeParse(await bb.storage.kv.get(key));
        if (!parsed.success) continue;
        const item = parsed.data;
        if (now > item.expiresAt) {
          await bb.storage.kv.delete(key).catch(() => undefined);
          continue;
        }
        const blockedRoles: string[] = [];
        for (const rName of item.roles) {
          const rec = roleMap.get(rName);
          if (!rec || await checkRolePrivate(rec)) blockedRoles.push(rName);
        }
        out.push({
          requestId: item.requestId,
          projectId: item.projectId,
          snippet: item.text.trim().slice(0, 160),
          roles: item.roles,
          blockedRoles,
          attachments: item.attachments,
          createdAt: item.createdAt,
          expiresAt: item.expiresAt,
        });
      }
      return out.sort((a, b) => a.createdAt - b.createdAt).slice(-4);
    },
    async confirmMentionDispatch({ threadId, requestId, grants }) {
      return serial(threadId, async () => {
        const key = pendingConfirmKey(threadId, requestId);
        let raw: unknown;
        try {
          raw = await bb.storage.kv.get(key);
        } catch {
          return { startedCount: 0, blockedReason: "Couldn’t verify this message’s confirmation state. Try again." };
        }
        const parsed = storedPendingConfirmSchema.safeParse(raw);
        if (!parsed.success) {
          return { startedCount: 0, blockedReason: "This confirmation was already handled or expired." };
        }
        const pending = parsed.data;
        if (Date.now() > pending.expiresAt) {
          await bb.storage.kv.delete(key).catch(() => undefined);
          bb.rpc.experimental_invalidate([`bot-mentions-pending:${threadId}`]);
          return { startedCount: 0, blockedReason: "This attachment confirmation expired. Resend to start bot tasks." };
        }
        // Atomically delete pending confirmation BEFORE spawning (fail closed if storage fails!).
        try {
          await bb.storage.kv.delete(key);
        } catch {
          return { startedCount: 0, blockedReason: "Couldn’t lock single-use confirmation, so no bot tasks were started." };
        }
        bb.rpc.experimental_invalidate([`bot-mentions-pending:${threadId}`]);

        const { policy } = await readMentionsPolicyUncached();
        const roles = await deps.roles().catch(() => []);
        let startedCount = 0;
        for (const roleName of pending.roles) {
          const ok = await dispatchMentionedRole({
            threadId,
            projectId: pending.projectId,
            sourceRole: pending.sourceRole,
            requestId: pending.requestId,
            roleName,
            roles,
            authored: pending.authored as Blocks,
            text: pending.text,
            grants,
            policy,
            expiresAt: pending.expiresAt,
          });
          if (ok) startedCount += 1;
        }
        return { startedCount };
      });
    },
    async cancelMentionDispatch({ threadId, requestId }) {
      await serial(threadId, async () => {
        await bb.storage.kv.delete(pendingConfirmKey(threadId, requestId));
        bb.rpc.experimental_invalidate([`bot-mentions-pending:${threadId}`]);
      });
      return null;
    },
  });

  bb.ui.registerMentionProvider({
    id: BOT_MENTION_PROVIDER, label: "Bots", triggers: ["@"],
    async search({ threadId, query }) {
      if (!threadId) return [];
      const eligible = await pickerRoles({ threadId });
      return botMentionItems(eligible, query, role => role.icon);
    },
    async resolve(itemId) {
      const identity = parseBotMentionId(itemId);
      const policy = await mentionsPolicy();
      if (!policy.dispatch) {
        return { context: "Bot Mentions task dispatch is currently off, so no separate bot task will start. Answer the user's message normally." };
      }
      const role = (await deps.roles().catch(() => [])).find(candidate => candidate.name === identity?.name &&
        matchesIdentity(candidate, identity.identity));
      return { context: role
        ? `The user mentioned the ${role.name} bot. BB handles eligible bot mentions separately. Answer the user's message normally without waiting for another task or starting a duplicate.`
        : "This mentioned bot is no longer available. Answer the user's message normally." };
    },
  });

  // Establish a baseline BEFORE admission, never spawn from a hook or resolve.
  async function beforeDispatch({ thread, input, initiator, queuedMessages }: MessageDispatchHookContext) {
    const users = queuedMessages.filter((row) => row.initiator === "user");
    const humanInput = queuedMessages.length ? users.flatMap((row) => row.content) : initiator === "user" ? input.blocks : [];
    let afterSeq: number | undefined;
    if (queuedMessages.length && mentionedBots(humanInput, bb.pluginId).length) {
      const [last] = await bb.sdk.threads.events.list({ threadId: thread.id, order: "desc", limit: "1" });
      afterSeq = last?.seq ?? 0;
      const rowIds = queuedMessages.map((row) => row.id);
      const key = queuePrefix(thread.id) + createHash("sha256").update(JSON.stringify(rowIds)).digest("hex");
      await bb.storage.kv.set(key, { afterSeq, rowIds, generation, proof: [...input.blocks], users: users.map((row) => ({ id: row.id, input: row.content })) });
    }
    if (mentionedBots(humanInput, bb.pluginId).length) {
      if (!baselineFallback.has(thread.id)) baselineFallback.set(thread.id, Date.now());
      if (typeof await bb.storage.kv.get(cursorKey(thread.id)) === "number") { baselineFallback.delete(thread.id); return; }
      await serial(thread.id, async () => {
        if (typeof await bb.storage.kv.get(cursorKey(thread.id)) === "number") return;
        if (afterSeq === undefined) {
          const [last] = await bb.sdk.threads.events.list({ threadId: thread.id, order: "desc", limit: "1" });
          afterSeq = last?.seq ?? 0;
        }
        await bb.storage.kv.set(cursorKey(thread.id), afterSeq);
        baselineFallback.delete(thread.id);
      });
    }
  }

  async function attributedInput(threadId: string, event: { seq: number; data: { requestId: string; initiator: string; input?: Blocks; inputGroups?: unknown[] } }): Promise<{ input: Blocks; unconfirmed?: boolean; queue?: { key: string; rowIds: string[] } } | null> {
    const input = event.data.input ?? [];
    for (const key of await bb.storage.kv.list(queuePrefix(threadId))) {
      const parsed = queueAttribution.safeParse(await bb.storage.kv.get(key));
      if (!parsed.success) continue;
      const group = parsed.data;
      if (event.seq <= group.afterSeq || (group.requestId && group.requestId !== event.data.requestId) || !matchesQueueInput(input, group.proof)) continue;
      const relevant = group.users.filter((row) => mentionedBots(row.input, bb.pluginId).length);
      let unconfirmed = false;
      for (const row of relevant) {
        if (await bb.storage.kv.get(receiptKey(threadId, row.id))) continue;
        if (group.generation === generation) return null;
        unconfirmed = true;
      }
      await bb.storage.kv.set(key, { ...group, requestId: event.data.requestId });
      return { input: group.users.flatMap((row) => row.input), unconfirmed, queue: { key, rowIds: group.rowIds } };
    }
    return { input: event.data.initiator === "user" && !event.data.inputGroups?.length ? input : [] };
  }

  async function scan(thread: Thread, sequence?: number) {
    if (disposed || thread.archivedAt || thread.deletedAt) return;
    const stored = await bb.storage.kv.get(cursorKey(thread.id));
    const notBefore = typeof stored === "number" ? undefined : baselineFallback.get(thread.id);
    if (typeof stored !== "number" && notBefore === undefined) return;
    let cursor = typeof stored === "number" ? stored : 0;
    while (!disposed) {
      const events = await bb.sdk.threads.events.list({ threadId: thread.id, afterSeq: String(cursor), types: ["client/turn/requested"], order: "asc", limit: "100" });
      for (const event of events) {
        let queue: { key: string; rowIds: string[] } | undefined;
        if (event.type === "client/turn/requested") {
          if (notBefore !== undefined && event.createdAt < notBefore) { cursor = event.seq; continue; }
          const attributed = await attributedInput(thread.id, event);
          if (attributed === null) return;
          const authored = attributed.input;
          queue = attributed.queue;
          const targets = mentionedBots(authored, bb.pluginId);
          if (targets.length) {
            const [operation] = await bb.sdk.threads.events.list({ threadId: thread.id, beforeSeq: String(event.seq), types: ["system/operation"], order: "desc", limit: "1" });
            if (operation?.type === "system/operation" && operation.data.operation === "edit_message" && operation.data.metadata?.requestSequence === event.seq) {
              cursor = event.seq;
              await bb.storage.kv.set(cursorKey(thread.id), cursor);
              continue;
            }
          }
          const current = targets.length ? await deps.sourceRole(thread.id).catch(() => undefined) : undefined;
          if (current !== undefined && targets.length) {
            const roles = await deps.roles().catch(() => []);
            const policy = await mentionsPolicy();
            const requestId = event.data.retryOfRequestId ?? event.data.requestId;
            const eligibleRoles = targets.filter((name) => name !== current);
            const committedAttachments = summarizeCommittedAttachments(authored, thread.projectId);
            const text = authored.flatMap((part) => part.type === "text" && !part.visibility ? [part.text] : []).join("\n");

            if (eligibleRoles.length > 0 && committedAttachments.length > 0 && policy.dispatch && !attributed.unconfirmed) {
              const sourcePrivate = await checkSourcePrivate(thread.id);
              if (policy.attachmentForwarding && !sourcePrivate) {
                // Stage post-commit per-requestId confirmation so EVERY committed submission
                // (native Send, identical overlapping drafts, queued, scheduled first message)
                // gets its own unique immutable approval boundary with zero composer-clear race!
                const stagedFlag = confirmStagedKey(thread.id, requestId);
                if (!(await bb.storage.kv.get(stagedFlag))) {
                  const now = Date.now();
                  const record = storedPendingConfirmSchema.parse({
                    requestId,
                    projectId: thread.projectId,
                    sourceRole: current,
                    text,
                    roles: eligibleRoles,
                    authored: authored as StoredPendingConfirm["authored"],
                    attachments: committedAttachments,
                    createdAt: now,
                    expiresAt: now + CONFIRM_TTL_MS,
                  });
                  await bb.storage.kv.set(stagedFlag, true);
                  await bb.storage.kv.set(pendingConfirmKey(thread.id, requestId), record);
                  bb.rpc.experimental_invalidate([`bot-mentions-pending:${thread.id}`]);
                }
              } else {
                // Private source or attachmentForwarding off: fail closed on attachments,
                // dispatch text-only immediately with honest source note.
                const reason = sourcePrivate
                  ? "Attachments weren’t shared because this chat is private."
                  : (policy.reason ?? "Sharing attachments on @mention is turned off.");
                const blockedSummary: BotMentionAttachmentSummary = {
                  mode: "blocked",
                  forwarded: [],
                  skipped: [{ name: "Attachments", reason }],
                };
                for (const roleName of eligibleRoles) {
                  await dispatchMentionedRole({
                    threadId: thread.id,
                    projectId: thread.projectId,
                    sourceRole: current,
                    requestId,
                    roleName,
                    roles,
                    authored,
                    text,
                    grants: [],
                    policy,
                    expiresAt: Date.now() + CONFIRM_TTL_MS,
                    preblockedAttachments: blockedSummary,
                  });
                }
              }
            } else {
              // No attachments (or dispatch off / unconfirmed queue): immediate normal path.
              for (const roleName of eligibleRoles) {
                await dispatchMentionedRole({
                  threadId: thread.id,
                  projectId: thread.projectId,
                  sourceRole: current,
                  requestId,
                  roleName,
                  roles,
                  authored,
                  text,
                  grants: [],
                  policy,
                  expiresAt: Date.now() + CONFIRM_TTL_MS,
                  unconfirmed: attributed.unconfirmed,
                });
              }
            }
          }
        }
        cursor = event.seq;
        await bb.storage.kv.set(cursorKey(thread.id), cursor);
        if (queue) {
          await bb.storage.kv.delete(queue.key);
          for (const id of queue.rowIds) await bb.storage.kv.delete(receiptKey(thread.id, id));
        }
      }
      if (events.length < 100) break;
    }
    if (sequence !== undefined && sequence > cursor) await bb.storage.kv.set(cursorKey(thread.id), sequence);
    baselineFallback.delete(thread.id);
  }

  bb.events.on("experimental_thread.events", ({ thread, sequence }) => serial(thread.id, () => scan(thread, sequence)).catch((error) => {
    bb.log.warn(`Bot mentions for ${thread.id}: ${String(error)}`);
  }));
  bb.events.on("thread.failed", ({ thread }) => {
    void markChildDeliveryFailed(thread.id).catch((error) => bb.log.warn(`Delivery status update for ${thread.id}: ${String(error)}`));
  });
  // Never promote submitted -> forwarded on thread.idle without an explicit recipient-side
  // receipt. Only check for provider/error to surface downstream delivery failures.
  bb.events.on("thread.idle", ({ thread }) => {
    void (async () => {
      const tracked = pendingChildDeliveries.get(thread.id) ?? await bb.storage.kv.get(childDeliveryKey(thread.id)).catch(() => null);
      if (!tracked) return;
      const errEvents = await bb.sdk.threads.events.list({ threadId: thread.id, types: ["provider/error"], limit: "1" });
      if (errEvents.length > 0) {
        await markChildDeliveryFailed(thread.id);
      } else {
        pendingChildDeliveries.delete(thread.id);
        await bb.storage.kv.delete(childDeliveryKey(thread.id)).catch(() => undefined);
      }
    })().catch((error) => bb.log.warn(`Delivery failure check for ${thread.id}: ${String(error)}`));
  });
  bb.events.on("message.dispatched", ({ entry }) => serial(entry.threadId, async () => {
    if (entry.initiator !== "user" || !mentionedBots(entry.content, bb.pluginId).length) return;
    const groups = await Promise.all((await bb.storage.kv.list(queuePrefix(entry.threadId))).map(async (key) => queueAttribution.safeParse(await bb.storage.kv.get(key))));
    const matchedGroup = groups.some((group) => group.success && group.data.users.some((row) => row.id === entry.id));
    if (matchedGroup) {
      await bb.storage.kv.set(receiptKey(entry.threadId, entry.id), true);
      await scan(await bb.sdk.threads.get({ threadId: entry.threadId }));
      return;
    }
    // Scheduled first-message fallback when Send now dispatches an edited row without a prior queue group.
    if (typeof await bb.storage.kv.get(cursorKey(entry.threadId)) !== "number") {
      await bb.storage.kv.set(cursorKey(entry.threadId), 0);
      await scan(await bb.sdk.threads.get({ threadId: entry.threadId }));
    }
  }).catch((error) => bb.log.warn(`Bot mention receipt for ${entry.threadId}: ${String(error)}`)));
  bb.events.on("message.cancelled", ({ entry }) => serial(entry.threadId, async () => {
    for (const key of await bb.storage.kv.list(queuePrefix(entry.threadId))) {
      const parsed = queueAttribution.safeParse(await bb.storage.kv.get(key));
      if (parsed.success && parsed.data.rowIds.includes(entry.id)) await bb.storage.kv.delete(key);
    }
  }).catch((error) => bb.log.warn(`Bot mention cancellation for ${entry.threadId}: ${String(error)}`)));

  return { beforeDispatch, scan: (thread: Thread) => serial(thread.id, () => scan(thread)) };
}
