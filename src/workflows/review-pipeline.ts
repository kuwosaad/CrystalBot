import { dirname, join } from "node:path";
import { landingKey, landingRecord } from "./landing-contract";
import { workspaceMatches } from "./pre-review-gate";
import { homedir } from "node:os";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { captureEnabled } from "../memory/titan-capture";
import { spawnPrivateThread } from "../routing/private-spawn";
import { resolveProviderPermission } from "../routing/provider-permission";
import { sameAttempt } from "./workflow-loops";
import type { TaskSlip } from "./task-slips-contract";
import type { createTaskSlips } from "./task-slips";
import type { VerificationRegistry } from "./verification";
import { existingThread } from "../chat/chat-menu";
import { latestRoleSegment, roleChainIds } from "../bots/role-switch";
import { withRoleHandoff } from "../bots/role-handoff";
import type { createHelperBatches } from "../team/helper-batches";

const text = z.string().trim().min(1).max(12000);
const file = z.object({ path: z.string().startsWith("/").max(1024), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export const reviewPacket = z.object({
  userWords: text, requirements: text, hostId: z.string().min(1).max(256), source: text,
  base: text, revision: text, artifacts: z.array(file).min(1).max(20), proof: text,
  ledger: z.array(file).max(20).optional(), recipients: z.array(file).max(20).optional(),
}).strict();
type Packet = z.infer<typeof reviewPacket>;
export type ReviewKind = "code" | "paper" | "outreach";
const record = z.object({
  kind: z.enum(["code", "paper", "outreach"]), parentId: z.string().nullable(), notify: z.boolean(), alerts: z.boolean().optional(), completionNotice: z.boolean().optional(), clearedNoticeSent: z.boolean().optional(),
  stage: z.enum(["awaiting", "ready", "dispatching", "assigned", "findings", "passed", "blocked"]), writerModel: z.string().optional(),
  localGate: z.boolean().optional(), packet: reviewPacket.optional(), receipt: z.string().nullable().optional(), build: z.string().nullable().optional(), reviewer: z.string().optional(),
  notice: z.string().optional(), delivered: z.boolean().optional(), summary: text.optional(), failedReviewerThread: z.string().optional(),
  failedReviewerProvider: z.enum(["codex", "claude-code"]).optional(), rounds: z.number().int().nonnegative().optional(), writerNudged: z.boolean().optional(), reviewerNudged: z.boolean().optional(),
}).strict();
const legacyMaxRounds = 3;
type Record = z.infer<typeof record>;
const key = (id: string) => `review-job:${id}`;
const MAX_ARTIFACT = 8 * 1024 * 1024;

/** A review that needs a writer or coordinator to act is not a batch hold. */
export async function reviewNeedsWork(bb: BbPluginApi, id: string) {
  const job = z.object({ stage: record.shape.stage }).safeParse(await bb.storage.kv.get(key(id)));
  return job.success && (job.data.stage === "findings" || job.data.stage === "blocked");
}

/** Only report a landing for the currently approved local packet. */
export async function batchLandingStatus(bb: BbPluginApi, id: string) {
  const kv = bb.storage.kv;
  const job = record.safeParse(await kv.get(key(id))).data;
  if (job?.kind !== "code" || !job.localGate || job.stage !== "passed" || !job.packet) return;
  const { revision, hostId } = job.packet;
  const row = landingRecord.safeParse(await kv.get(landingKey(id, revision))).data;
  if (!row || row.threadId !== id || row.revision !== revision || row.hostId !== hostId) return;
  const reason = row.error?.replace(/\s+/g, " ").trim() || "check landing status";
  switch (row.state) {
    case "verified_live": return "landed live";
    case "failed": return "landing failed: " + reason;
    case "rolled_back": return "rolled back: " + reason;
    case "superseded": return "superseded by @thread:" + row.replacedBy;
    default: return "landing in progress";
  }
}

function reviewerFor(provider: string | null | undefined, model: string | null | undefined) {
  const value = model?.toLowerCase() ?? "";
  if (/^(?:anthropic\/)?claude[-/]/.test(value)) return { providerId: "codex", model: "gpt-6.2-sol" };
  if (/^(?:(?:google|openai)\/)?(?:gemini|gpt)[-/]/.test(value)) return { providerId: "claude-code", model: "claude-opus-5-5" };
  if (provider === "claude-code") return { providerId: "codex", model: "gpt-6.2-sol" };
  if (["codex", "acp-codex-gemini", "acp-claude-gemini", "acp-antigravity"].includes(provider ?? "")) return { providerId: "claude-code", model: "claude-opus-5-5" };
  return null;
}
/** Used when the user has no code-review skill of their own. */
const BUILT_IN_REVIEW = "Review the exact supplied diff against requirements and proof. Look for correctness bugs, regressions, security and data-loss risks, and missing tests for risky changes. Report only problems you verified in the code, each with its file, line and a concrete failure.";
/** Files listed once under their shared folder, so a long absolute prefix is not repeated per file. */
function fileList(label: string, items: readonly { path: string; sha256: string }[] = []) {
  if (!items.length) return [];
  const parts = items.map((item) => item.path.split("/"));
  let shared = parts[0].length - 1;
  for (const part of parts) {
    let i = 0;
    while (i < shared && i < part.length - 1 && part[i] === parts[0][i]) i++;
    shared = i;
  }
  const root = parts[0].slice(0, shared).join("/");
  const lines = items.map((item) => `- ${root ? item.path.slice(root.length + 1) : item.path}  sha256 ${item.sha256}`);
  return [`${label}${root ? ` (paths relative to ${root}/)` : ""}:`, ...lines];
}

/** The user's words appear once; every other packet field appears once as plain text. */
export function reviewPrompt(id: string, instruction: string, packet: Packet) {
  return [
    `The user's exact words: ${packet.userWords}`, "", instruction, "",
    `Requirements: ${packet.requirements}`, `Source: ${packet.source}`, `Base: ${packet.base}`,
    `Revision: ${packet.revision}`, `Proof: ${packet.proof}`, "",
    ...fileList("Files", packet.artifacts), ...fileList("Source ledger", packet.ledger), ...fileList("Recipient records", packet.recipients), "",
    "Do not spawn other BB roles or nested sub-workers to perform this review; complete the review directly in this thread. This overrides any skill step asking for parallel helpers.",
    `Check every supplied file digest before reading. Review only this packet. Submit your explicit verdict with bb team review verdict ${id} --verdict pass|findings --summary <your findings or clearance>. A prose reply alone does not clear this review.`,
  ].join("\n");
}

export async function reportToParent(bb: BbPluginApi, parentId: string, text: string) {
  const [rootId] = await roleChainIds(bb.storage.kv, parentId);
  await withRoleHandoff(bb, rootId ?? parentId, async () => {
    const threadId = await latestRoleSegment(bb.storage.kv, parentId);
    const parent = await bb.sdk.threads.get({ threadId });
    if (parent.archivedAt || parent.deletedAt) return;
    await bb.sdk.threads.send({ threadId, mode: "steer-if-supported", input: [{ type: "text", visibility: "agent-only", mentions: [], text }] });
  });
}

export function createReviewPipeline(bb: BbPluginApi, verification: VerificationRegistry, pause: (id: string, expectedHostId: string) => Promise<void>, prepareReviewer: (id: string) => Promise<void> = async () => {},
  slips?: Pick<ReturnType<typeof createTaskSlips>, "forWorker" | "needsGate" | "limitAdvice">) {
  const kv = bb.storage.kv;
  const running = new Set<string>();
  const writes = new Map<string, Promise<void>>();
  async function locked<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = writes.get(id) ?? Promise.resolve();
    let release!: () => void;
    const done = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => done);
    writes.set(id, tail);
    await previous;
    try { return await work(); }
    finally { release(); if (writes.get(id) === tail) writes.delete(id); }
  }
  async function save(id: string, value: Record) {
    await kv.set(key(id), value);
    bb.rpc.experimental_invalidate(["reviews"]);
  }
  let helperBatches: ReturnType<typeof createHelperBatches> | undefined;
  let completion: (id: string) => Promise<void> = async () => {};
  let verdictHook: (id: string, result: "pass" | "findings", summary: string) => void | Promise<void> = () => {};
  async function get(id: string) { const parsed = record.safeParse(await kv.get(key(id))); return parsed.success ? parsed.data : null; }
  /** Every review file's current bytes match its recorded digest. Same file-identity rules as receipt evidence. */
  async function files(packet: Packet) {
    for (const item of [...packet.artifacts, ...(packet.ledger ?? []), ...(packet.recipients ?? [])]) {
      if (await verification.digest(packet.hostId, item.path, MAX_ARTIFACT) !== item.sha256) throw new Error("Review artifact is missing or its digest changed.");
    }
  }
  /** A code review covers the pinned build. Reviews recorded before builds were tracked fall back to their receipt. */
  const covers = (job: Record, identity: { build: string | null; receipt: string | null }) =>
    job.build ? identity.build === job.build : identity.receipt === job.receipt;
  async function current(id: string, job: Record) {
    if (job.kind !== "code") return true;
    if (job.localGate && job.packet) {
      const config = await bb.sdk.system.config();
      return config.primaryHostId === job.packet.hostId && workspaceMatches(job.packet.source, job.packet.base, job.packet.revision);
    }
    const receipt = await verification.currentReceipt(id);
    return receipt !== null && covers(job, receipt);
  }
  async function notice(id: string, job: Record, reason: string) {
    if (!job.parentId || job.alerts !== true || job.notice === reason) return;
    await reportToParent(bb, job.parentId, `Review for @thread:${id} is ${reason}. Check its review status before reporting completion.`);
    await save(id, { ...job, notice: reason });
  }
  async function nudge(id: string, job: Record, who: "writer" | "reviewer") {
    const flag = who === "writer" ? "writerNudged" : "reviewerNudged";
    const reason = who === "writer" ? "waiting for a review packet" : "waiting for the reviewer's verdict";
    if (job[flag]) { await notice(id, job, reason); return; }
    const target = who === "writer" ? id : job.reviewer;
    if (!target) return;
    await save(id, { ...job, [flag]: true });
    await bb.sdk.threads.send({ threadId: target, mode: "steer-if-supported", input: [{ type: "text", visibility: "agent-only", mentions: [], text: who === "writer" ? "Please submit the required review packet, or report what blocks it." : `Please submit your review verdict for ${id}, or report what blocks it.` }] });
  }
  async function register(id: string, kind: ReviewKind, parentId: string | null, notify: boolean, alerts = true, writerModel?: string, completionNotice = alerts) {
    if (await kv.get(key(id))) throw new Error("Review job already exists.");
    await save(id, { kind, parentId, notify, alerts, completionNotice, ...(writerModel ? { writerModel } : {}), stage: "awaiting" });
  }
  // Only the authenticated slip assignment can change the budget. Never take an
  // id or a limit from a writer's packet. Keep the binding outside the strict job.
  const binding = (id: string) => "review-slip:" + id;
  async function inactive(id: string) {
    const bound = await kv.get<string>(binding(id));
    const active = slips?.forWorker(id);
    return bound && (active?.id !== bound || active.state !== "reviewing" || slips?.needsGate(bound));
  }
  async function budget(id: string, job: Record, verdict = false) {
    const previous = await kv.get<string>(binding(id));
    const slip = slips?.forWorker(id);
    if (verdict && previous && previous !== slip?.id)
      throw Error("The assigned review slip is no longer active.");
    // Keep a verdict counted even if its post-save hook was interrupted.
    const recorded = (previous ?? undefined) === slip?.id ? job.rounds ?? 0 : 0;
    const rounds = Math.max(slip?.rounds ?? 0, recorded);
    const limit = slip?.maxRounds ?? legacyMaxRounds;
    if (rounds >= limit && (slip || job.stage !== "passed"))
      throw Error("Review round limit reached (" + rounds + "/" + limit + "). " + (slip ? slips!.limitAdvice(slip) : "Ask the coordinator for a new approach."));
    if (slip?.state === "blocked") throw Error("Review slip blocked: " + slip.blockedReason);
    return { slip, rounds, limit };
  }
  async function bind(id: string, job: Record, slipId?: string) {
    // Preserve the last pre-upgrade finding before a new packet replaces it.
    if (slipId && job.summary && job.reviewer && (job.stage === "findings" || job.stage === "blocked") && !await kv.get("review-finding:" + job.reviewer))
      await kv.set("review-finding:" + job.reviewer, { writer: id, summary: job.summary, revision: job.packet?.revision });
    if (slips?.forWorker(id)?.id !== slipId) throw Error("The assigned review slip changed during submission.");
    // Only detach a closed slip on replacement. A failed submission must
    // not make a cancelled reviewer's verdict valid again.
    if (slipId) await kv.set(binding(id), slipId);
    else await kv.delete(binding(id));
  }
  async function submit(id: string, actor: string, raw: unknown, onSubmitted?: (alreadyPassed: boolean) => void, localGate = false, attempt?: TaskSlip) {
    return locked(id, async () => {
    if (id !== actor) throw new Error("Only the writer can submit its review packet.");
    const job = await get(id); if (!job) throw new Error("No review job exists.");
    const { slip, rounds } = await budget(id, job);
    // The gate belongs to one attempt. Cancellation removes the worker lookup,
    // which must never turn a managed submission into an unbound legacy one.
    const stale = () => {
      const active = slips?.forWorker(id);
      return attempt && (!active || !sameAttempt(attempt, active));
    };
    const changed = "The assigned review slip changed during submission.";
    if (stale()) throw Error(changed);
    if (job.stage === "dispatching") throw new Error("A review is already being created.");
    if (!localGate && slip && slips?.needsGate(slip.id)) throw new Error("Run bb team complete for the changed diff.");
    if ((job.stage === "assigned" || job.stage === "blocked") && job.reviewer) {
      const reviewer = localGate ? await leftover(job.reviewer) : await bb.sdk.threads.get({ threadId: job.reviewer });
      if (reviewer && ((reviewer.status !== "idle" && reviewer.status !== "error") || reviewer.queuedMessageCount)) throw new Error("The assigned reviewer is still active or queued.");
    }
    const packet = reviewPacket.parse(raw);
    if (job.kind === "paper" && !packet.ledger?.length) throw new Error("Paper reviews require source ledger files.");
    if (job.kind === "outreach" && !packet.recipients?.length) throw new Error("Outreach reviews require sourced recipient and competitor records.");
    await files(packet);
    let receipt: string | null = null;
    let build: string | null = null;
    if (job.localGate && !localGate) {
      if (JSON.stringify(job.packet) !== JSON.stringify(packet)) throw new Error("Run bb team complete for the changed diff.");
      localGate = true;
    }
    if (job.kind === "code" && localGate) {
      if (packet.artifacts.length !== 1 || packet.artifacts[0].sha256 !== packet.revision || !await current(id, { ...job, localGate: true, packet })) throw new Error("The reviewed diff no longer matches the workspace.");
      if (stale()) throw Error(changed);
      if (job.stage === "passed" && job.localGate && job.packet?.revision === packet.revision) {
        onSubmitted?.(true);
        return { alreadyPassed: true as const };
      }
      await verification.setReview(id, "pending");
    } else if (job.kind === "code") {
      const code = await verification.currentReceipt(id);
      if (!code || code.revision !== packet.revision) throw new Error("Submit a matching current receipt and pinned revision before requesting review.");
      ({ receipt, build } = code);
      // New proof for a build that already passed (local, then live) keeps its review, as long as
      // what the reviewer approved is still intact. Changed review files go through a fresh review.
      if (job.stage === "passed" && job.build && job.build === build && job.packet
        && await files(job.packet).then(() => true, () => false)) {
        onSubmitted?.(true);
        return { alreadyPassed: true as const };
      }
      await verification.setReview(id, "pending");
    }
    await bind(id, job, slip?.id);
    if (stale()) throw Error(changed);
    await save(id, { ...job, rounds, ...(slip ? { summary: undefined } : {}), stage: "ready", packet, receipt, build, localGate, reviewer: undefined, failedReviewerThread: undefined, failedReviewerProvider: undefined, reviewerNudged: false, notice: undefined, delivered: false, clearedNoticeSent: false });
    if (stale()) {
      // Cancellation landed inside the KV write. The writer lock still excludes dispatch.
      await save(id, job);
      throw Error(changed);
    }
    onSubmitted?.(false);
    void dispatch(id);
    return { alreadyPassed: false as const };
    });
  }
  /** The reviewer as BB has it now, or null when it's gone for good and can't get in a new review's way. */
  async function leftover(reviewer: string) {
    const thread = await existingThread(bb, reviewer);
    return thread && !thread.archivedAt && !thread.deletedAt ? thread : null;
  }
  /** Lets the writer submit again after a review that ended without a verdict. Only `move`, one slip write, changes anything:
   *  the saved review stays as it is until a passed gate submits the next one. */
  async function reopen<T>(id: string, move: () => T) {
    return locked(id, async () => {
      const job = await get(id);
      if (job?.stage === "ready" || job?.stage === "dispatching" || job?.stage === "assigned")
        throw new Error("This slip's review is still in progress, so it can't be replaced. End your turn and wait: the verdict arrives in this chat.");
      // A saved verdict always has a summary, also when it blocked the review at the round limit.
      if (job?.stage !== "blocked" || job.summary !== undefined)
        throw new Error("This slip's review already has a verdict or can't be reopened. Ask the slip's owner how to go on.");
      await budget(id, job);
      const reviewer = job.reviewer ? await leftover(job.reviewer) : null;
      if (reviewer && ((reviewer.status !== "idle" && reviewer.status !== "error") || reviewer.queuedMessageCount))
        throw new Error(`The last review ended without a verdict, but its reviewer @thread:${reviewer.id} is still running. Run bb team complete again once it stops.`);
      return move();
    });
  }
  async function repin(id: string, actor: string, build: { installedDigest: string; revision: string }) {
    return locked(id, async () => {
      if (id !== actor) throw new Error("Only the writer can repin its build.");
      const job = await get(id);
      if (!job || job.kind !== "code" || (job.stage !== "findings" && job.stage !== "blocked")) throw new Error("Repinning is allowed after findings or a blocked review.");
      const { slip, rounds } = await budget(id, job);
      if (job.reviewer) {
        const reviewer = await bb.sdk.threads.get({ threadId: job.reviewer });
        if ((reviewer.status !== "idle" && reviewer.status !== "error") || reviewer.queuedMessageCount) throw new Error("The assigned reviewer is still active or queued.");
      }
      await verification.repinBuild(id, build);
      await bind(id, job, slip?.id);
      await save(id, { ...job, rounds, ...(slip ? { summary: undefined } : {}), stage: "awaiting", packet: undefined, receipt: undefined, build: undefined, reviewer: undefined, delivered: false, clearedNoticeSent: false });
    });
  }
  let publicReviewer: ((id: string, writer: string) => Promise<void>) | undefined;
  async function dispatch(id: string) {
    if (running.has(id)) return;
    running.add(id);
    try { await locked(id, async () => {
    try {
      const job = await get(id); if (!job || job.stage !== "ready" || !job.packet) return;
      if (await inactive(id)) return;
      const writer = await bb.sdk.threads.get({ threadId: id });
      if (writer.status !== "idle" || writer.queuedMessageCount) return;
      const head = await Promise.resolve().then(() => bb.sdk.threads.experimental_headState({ threadId: id })).catch(() => null);
      const observedModel = head?.modelFallback?.fallbackModel ?? head?.contextWindowUsage?.snapshot?.model ?? job.writerModel;
      const primary = reviewerFor(writer.providerId, observedModel);
      const writerIsGemini = /^(?:google\/)?gemini[-/]/i.test(observedModel ?? "") || (!observedModel && ["acp-codex-gemini", "acp-claude-gemini", "acp-antigravity"].includes(writer.providerId ?? ""));
      const family = job.failedReviewerProvider
        ? job.failedReviewerProvider === "claude-code" && writerIsGemini
          ? { providerId: "codex", model: "gpt-6.2-sol" }
          : { providerId: "acp-antigravity", model: "gemini-4-neon" }
        : primary;
      if (!family || !writer.environmentId || !writer.projectId) throw new Error("Writer provider or environment is unavailable.");
      const environment = await bb.sdk.environments.get({ environmentId: writer.environmentId });
      if (environment.hostId !== job.packet.hostId) throw new Error("Review files must be on the writer environment host.");
      const mode = await resolveProviderPermission(bb, family.providerId, "full", { environmentId: writer.environmentId });
      if (mode !== "full") throw new Error("The reviewer provider does not support full permission on this environment.");
      const skillPath = join(homedir(), ".agents/skills/code-review/SKILL.md");
      let hasSkill = false;
      if (job.kind === "code") {
        const skill = await bb.sdk.files.read({ hostId: environment.hostId, path: skillPath, rootPath: dirname(skillPath) }).catch((error: { code?: unknown }) => {
          // Only a file BB confirms is absent may fall back. An unreadable skill still blocks.
          if (error?.code === "ENOENT") return null;
          throw error;
        });
        hasSkill = skill !== null;
        if (skill && !skill.sizeBytes) throw new Error("The code-review skill is empty on the writer host.");
      }
      await files(job.packet);
      if (!await current(id, job)) throw new Error("The pinned build or its receipt changed.");
      if (await inactive(id)) return;
      await save(id, { ...job, stage: "dispatching" });
      const packet = job.packet;
      const instruction = job.kind === "code" ? !hasSkill ? BUILT_IN_REVIEW : `Read and follow the code-review skill at ${skillPath}. Review the exact supplied diff against requirements and proof.` : job.kind === "paper" ? "Check every numeric claim and chart against the supplied source ledger, including omissions." : "Check competitor claims and recipient affiliation against the supplied sourced records. Do not send or publish anything.";
      const prompt = reviewPrompt(id, instruction, packet);
      await spawnPrivateThread(bb, { projectId: writer.projectId, environment: { type: "reuse", environmentId: writer.environmentId }, parentThreadId: id, parentNotifications: "off", providerId: family.providerId, model: family.model, permissionMode: mode, executionInputSources: { providerId: "explicit", model: "explicit", permissionMode: "explicit" }, title: writer.title ? `Review: ${writer.title}` : "Independent review", prompt }, {
        beforeDispatch: async (reviewer) => {
          await prepareReviewer(reviewer);
          // Recheck at the last possible point before releasing the artifact prompt.
          if (reviewer === id) throw new Error("A writer cannot review its own work.");
          if (await captureEnabled(bb, id) !== true) await pause(reviewer, environment.hostId);
          else if (job.alerts === true && writer.parentNotifications !== "off" && writer.visibility !== "hidden") {
            await publicReviewer?.(reviewer, id);
          }
          await files(packet);
          if (!await current(id, job)) throw new Error("The pinned build or its receipt changed.");
          await save(id, { ...job, stage: "assigned", reviewer });
          if (await captureEnabled(bb, id) !== true) {
            if (publicReviewer) await prepareReviewer(reviewer);
            await pause(reviewer, environment.hostId);
          }
          if (await inactive(id)) throw Error("The assigned review slip is no longer active.");
          return prompt;
        },
      });
    } catch (error) {
      const latest = await get(id);
      if (latest && latest.stage !== "passed") {
        const blocked = { ...latest, stage: "blocked" as const };
        await save(id, blocked);
        await notice(id, blocked, "blocked");
      }
      bb.log.warn(`Review dispatch failed: ${String(error)}`);
    }
    }); } finally { running.delete(id); }
  }
  async function verdict(id: string, actor: string, result: "pass" | "findings", summary: string) {
    return locked(id, async () => {
    const job = await get(id);
    if (actor === id || !job || job.stage !== "assigned" || !job.packet || job.reviewer !== actor) throw new Error("Only the assigned reviewer can submit this verdict.");
    if (!summary.trim() || summary.length > 12000) throw new Error("Supply a bounded review summary.");
    try {
      await files(job.packet);
      if (!await current(id, job)) throw new Error("The build or evidence changed.");
    } catch {
      const blocked = { ...job, stage: "blocked" as const };
      await save(id, blocked);
      await notice(id, blocked, "waiting for a new review packet");
      throw new Error("The artifact or receipt changed; submit a new packet after this reviewer stops.");
    }
    const { slip, rounds: used, limit } = await budget(id, job, true);
    if (job.kind === "code") {
      if (result === "pass") await verification.setReview(id, "passed", job.build ?? job.receipt ?? undefined);
    }
    const rounds = result === "pass" ? (slip ? used : 0) : used + 1;
    const capped = result === "findings" && rounds >= limit;
    if (slip && result === "findings")
      await kv.set("review-finding:" + actor, { writer: id, slipId: slip.id, revision: job.packet.revision, rounds, summary });
    const updated = { ...job, stage: result === "pass" ? "passed" as const : capped ? "blocked" as const : "findings" as const, rounds, ...(result === "pass" ? { writerNudged: false } : {}), summary };
    await save(id, updated);
    try { await verdictHook(id, result, summary); }
    catch (error) { bb.log.warn(`Review verdict hook for ${id}: ${String(error)}`); }
    if (result === "pass") await deliverCompletion(id);
    else if (capped) await notice(id, updated, "review round limit reached. " + (slip ? slips!.limitAdvice(slip) : "Escalation needed."));
    else {
      const [sourceCapture, writerCapture] = await Promise.all([captureEnabled(bb, actor), captureEnabled(bb, id)]);
      if (sourceCapture === true || writerCapture === false) {
        await bb.sdk.threads.send({ threadId: id, mode: "steer-if-supported", input: [{ type: "text", visibility: "agent-only", mentions: [], text: `The independent review found issues. Verify and fix them. ${job.localGate ? "Run bb team complete again from your worktree." : "Resubmit the updated evidence for review."} Findings:\n${summary}` }] });
        // The writer has the findings and fixes them itself; the coordinator has nothing to do yet. Record it without a wakeup.
        await save(id, { ...updated, notice: "waiting for fixes" });
      } else {
        await notice(id, updated, "waiting for privacy controls before findings can be transferred");
      }
    }
    });
  }
  /** Called by verification right after it checked the receipt, so only the review's own files and build are left to check. */
  async function reviewStillCurrent(id: string, identity: { build: string | null; receipt: string | null }) {
    const job = await get(id);
    if (!job || job.stage !== "passed" || !job.packet) return false;
    try { await files(job.packet); return job.kind !== "code" || (job.localGate ? await current(id, job) && (await verification.getJob(id))?.build?.revision === job.packet.revision : covers(job, identity)); }
    catch { return false; }
  }
  verification.setReviewCheck(reviewStillCurrent);
  /** Delivery gate: the reviewed files, a fresh receipt for the same build, and a review that is not pending. */
  async function ready(id: string) {
    const job = await get(id); if (!job) return (await kv.get(key(id))) == null;
    if (job.stage !== "passed" || !job.packet) return false;
    try {
      await files(job.packet);
      if (job.kind !== "code") return true;
      if (job.localGate) {
        const row = await kv.get<{state: string}>(landingKey(id, job.packet.revision));
        if (row && ["approved", "integrating", "testing", "installing"].includes(row.state)) return false;
        return await current(id, job);
      }
      const receipt = await verification.currentReceipt(id);
      return receipt !== null && receipt.review !== "pending" && covers(job, receipt);
    } catch { return false; }
  }
  async function deliverCompletion(id: string) {
    const job = await get(id);
    if (!job || job.stage !== "passed" || job.delivered || !await ready(id)) return;
    await completion(id);
    await markDelivered(id);
  }
  async function scan() {
    for (const name of await kv.list("review-job:")) {
      const id = name.slice("review-job:".length); const job = await get(id);
      if (job?.stage === "ready") await dispatch(id);
      if (job?.stage === "passed" && !job.delivered) await locked(id, async () => {
        const current = await get(id);
        if (current?.stage === "passed" && !current.delivered) await deliverCompletion(id);
      });
      if (job?.stage === "assigned" && job.reviewer) await locked(id, async () => {
        const current = await get(id);
        if (current?.stage !== "assigned" || !current.reviewer) return;
        const reviewer = await bb.sdk.threads.get({ threadId: current.reviewer }).catch(() => null);
        if (!reviewer || reviewer.status === "error" || reviewer.archivedAt || reviewer.deletedAt) {
          const blocked = { ...current, stage: "blocked" as const };
          await save(id, blocked); await notice(id, blocked, "blocked");
        } else if (reviewer.status === "idle" && !reviewer.queuedMessageCount) {
          await nudge(id, current, "reviewer");
        }
      });
      // A crash during creation cannot safely be retried without risking a second reviewer.
      if (job?.stage === "dispatching" && !running.has(id)) await locked(id, async () => {
        const current = await get(id);
        if (current?.stage !== "dispatching") return;
        const blocked = { ...current, stage: "blocked" as const }; await save(id, blocked); await notice(id, blocked, "blocked");
      });
    }
  }
  bb.events.on("thread.idle", ({ thread }) => { void (async () => {
    // An idle transition between queued turns is not a missing packet or verdict.
    if (thread.queuedMessageCount) return;
    await dispatch(thread.id);
    await locked(thread.id, async () => {
      const own = await get(thread.id);
      // Once per job: a paused or resumed writer going idle again is not news.
      if (own?.stage === "awaiting" && own.notice === undefined) await nudge(thread.id, own, "writer");
    });
    // A reviewer is spawned as its writer's child, so its job is found directly.
    // A reviewer moved elsewhere is still caught by the periodic scan below.
    const writer = thread.parentThreadId;
    if (writer && (await get(writer))?.reviewer === thread.id) await locked(writer, async () => {
      const current = await get(writer);
      if (current?.stage === "assigned" && current.reviewer === thread.id) await nudge(writer, current, "reviewer");
    });
  })().catch((error: unknown) => bb.log.warn(`Review idle check failed: ${String(error)}`)); });
  bb.events.on("turn.failed", (event) => { void (async () => {
    if (event.errorInfo?.category !== "rate-limit") return;
    const reviewer = await bb.sdk.threads.get({ threadId: event.threadId });
    const writer = reviewer.parentThreadId;
    if (!writer) return;
    let retry = false;
    await locked(writer, async () => {
      const job = await get(writer);
      if (!job || (job.stage !== "assigned" && !(job.stage === "blocked" && job.failedReviewerThread === event.threadId)) || job.reviewer !== event.threadId || job.failedReviewerProvider) return;
      if (reviewer.providerId !== "claude-code" && reviewer.providerId !== "codex") return;
      if (await inactive(writer)) return;
      await save(writer, { ...job, stage: "ready", reviewer: undefined, failedReviewerThread: undefined, notice: undefined, reviewerNudged: false, failedReviewerProvider: reviewer.providerId });
      retry = true;
    });
    if (retry) await dispatch(writer);
  })().catch((error: unknown) => bb.log.warn(`Review rate-limit recovery failed: ${String(error)}`)); });
  bb.events.on("thread.failed", ({ thread }) => { void (async () => {
    const writer = thread.parentThreadId;
    if (!writer || (await get(writer))?.reviewer !== thread.id) return;
    await locked(writer, async () => {
      const current = await get(writer);
      if (current?.stage !== "assigned" || current.reviewer !== thread.id) return;
      const blocked = { ...current, stage: "blocked" as const, failedReviewerThread: thread.id }; await save(writer, blocked); await notice(writer, blocked, "blocked");
    });
  })().catch((error: unknown) => bb.log.warn(`Review failure check failed: ${String(error)}`)); });
  bb.background.schedule("recover-reviews", "*/5 * * * *", scan);
  void scan().catch((error: unknown) => bb.log.warn(`Review recovery failed: ${String(error)}`));
  async function activeParticipants() {
    const active = new Set<string>();
    const names = await kv.list("review-job:");
    await Promise.all(names.map(async name => {
      const writer = name.slice("review-job:".length);
      const job = await get(writer);
      if (job?.stage === "assigned" && job.reviewer) active.add(job.reviewer);
      if (job?.stage === "awaiting" || job?.stage === "findings") active.add(writer);
    }));
    return active;
  }
  /** Every thread this pipeline started as a reviewer, read in one pass. */
  async function managedReviewers() {
    const reviewers = new Set<string>();
    for (const name of await kv.list("review-job:")) {
      const reviewer = (await get(name.slice("review-job:".length)))?.reviewer;
      if (reviewer) reviewers.add(reviewer);
    }
    return reviewers;
  }
  async function stages(ids: readonly string[]) {
    const keys = new Set(await kv.list("review-job:"));
    return Promise.all(ids.filter((id) => keys.has(key(id))).map(async (id) => ({ threadId: id, reviewStage: (await get(id))?.stage ?? "unknown" as const })));
  }
  async function markDelivered(id: string) {
    const job = await get(id);
    if (job) await save(id, { ...job, delivered: true });
  }
  async function markNoticeSent(id: string) {
    const job = await get(id);
    if (job) await save(id, { ...job, clearedNoticeSent: true });
  }
  return {
    register, submit, reopen, repin, verdict, ready, get, stages, markDelivered, markNoticeSent, scan, managedReviewers, activeParticipants,
    pendingBatch: async (id: string) => await helperBatches?.contains(id) ? helperBatches : undefined,
    onCompletion: (fn: (id: string) => Promise<void>, batches: ReturnType<typeof createHelperBatches>) => {
      completion = fn;
      helperBatches = batches;
    },
    onPublicReviewer: (fn: NonNullable<typeof publicReviewer>) => { publicReviewer = fn; },
    onVerdict: (fn: (id: string, result: "pass" | "findings", summary: string) => void | Promise<void>) => { verdictHook = fn; },
  };
}
export type ReviewPipeline = ReturnType<typeof createReviewPipeline>;

/** Clearance notices for helpers outside a batch. Batched helpers are reported by the batch. */
export function connectReviewCompletion(bb: BbPluginApi, reviews: ReviewPipeline, batches: ReturnType<typeof createHelperBatches>) {
  reviews.onCompletion(async (id) => {
    const job = await reviews.get(id);
    if (!job) return;
    // A helper in a batch reports once, in the batch's final update.
    if (await batches.contains(id)) { await batches.scan(id); return; }
    if (job.localGate && job.packet && await bb.storage.kv.get(landingKey(id, job.packet.revision))) return;
    if (job.kind === "code" && job.parentId && (job.completionNotice ?? job.alerts === true) && !job.clearedNoticeSent) {
      await reportToParent(bb, job.parentId, `Review cleared: @thread:${id}`);
      await reviews.markNoticeSent(id);
    }
    if (job.kind !== "code" && job.parentId && job.notify) {
      await reportToParent(bb, job.parentId, `Review cleared: @thread:${id}`);
    }
  }, batches);
}
