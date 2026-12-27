import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { stat } from "node:fs/promises";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { receiptInput, stableTarget, buildIdentity, jobTarget, type JobTarget, type VerificationStatus, type VerificationTarget } from "./verification-contract";

const PREFIX = "verification-job:";
const MAX_PROOF = 96 * 1024;
const MAX_INSTALL = 8 * 1024 * 1024;
const storedJob = z.object({ version: z.literal(1), registeredAt: z.number().int().nonnegative(), target: stableTarget, build: buildIdentity.extend({ pinnedAt: z.number().int().nonnegative() }).optional(), review: z.enum(["pending", "passed"]).optional(), receipt: receiptInput.extend({ evidenceCopy: z.string().max(MAX_PROOF * 2) }).optional() }).strict();
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
type StoredJob = z.infer<typeof storedJob>;
/** The bot a thread belongs to. One operation over many threads can pass a version that shares one placement read. */
export type BotOf = (threadId: string) => Promise<string | null>;
/** Whether a passed review still covers this build (identities from the record the receipt was checked against). */
type ReviewCheck = (threadId: string, identity: { build: string | null; receipt: string | null }) => Promise<boolean>;

export function createVerificationRegistry(bb: BbPluginApi, botFor: BotOf, chiefFor?: (threadId: string) => Promise<string | null>) {
  const kv = bb.storage.kv;
  const writes = new Map<string, Promise<void>>();
  async function writeJob<T>(threadId: string, work: () => Promise<T>): Promise<T> {
    const previous = writes.get(threadId) ?? Promise.resolve();
    let release!: () => void;
    const done = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => done);
    writes.set(threadId, tail);
    await previous;
    try { return await work(); }
    finally { release(); if (writes.get(threadId) === tail) writes.delete(threadId); }
  }
  let shipped: (id: string, target: StoredJob["target"]) => Promise<boolean> = async () => false;
  let reviewCheck: ReviewCheck = async () => false;
  const refresh = () => bb.rpc.experimental_invalidate(["verification"]);
  async function read(hostId: string, path: string, limit = MAX_PROOF) {
    const file = await bb.sdk.files.read({ hostId, path, rootPath: dirname(path) });
    if (file.sizeBytes < 1 || file.sizeBytes > limit) throw new Error(`File must contain between 1 and ${limit} bytes.`);
    const bytes = Buffer.from(file.content, file.contentEncoding === "base64" ? "base64" : "utf8");
    if (bytes.length !== file.sizeBytes || hash(bytes) !== file.sha256) throw new Error("File digest or size did not match its content.");
    return bytes;
  }
  // Only the server's primary host shares this process's filesystem. Other
  // hosts always use SDK reads, and metadata errors never reuse cached hashes.
  const digests = new Map<string, { fingerprint: string; digest: string }>();
  async function fingerprint(hostId: string, path: string): Promise<string | null> {
    try {
      const config = await bb.sdk.system.config();
      if (config.primaryHostId !== hostId || (await bb.sdk.hosts.get({ hostId })).status !== "connected") return null;
      const info = await stat(path, { bigint: true });
      if (!info.isFile()) return null;
      return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
    } catch { return null; }
  }
  async function fileDigest(hostId: string, path: string, limit: number) {
    const key = JSON.stringify([hostId, path, limit]);
    const before = await fingerprint(hostId, path);
    const cached = digests.get(key);
    if (before && cached?.fingerprint === before) return cached.digest;
    digests.delete(key);
    const bytes = await read(hostId, path, limit);
    const result = hash(bytes);
    const after = before && await fingerprint(hostId, path);
    if (before && after === before) {
      if (digests.size >= 512) digests.delete(digests.keys().next().value!);
      digests.set(key, { fingerprint: before, digest: result });
    }
    return result;
  }
  async function checkTarget(threadId: string, target: VerificationTarget, botOf: BotOf = botFor) {
    if (!target.targetThreadId) throw new Error("Live verification needs a target thread.");
    if (target.targetThreadId === threadId) throw new Error("The verification target must be a separate thread from the writer.");
    const id = target.targetThreadId;
    const [thread, identity] = await Promise.all([
      bb.sdk.threads.get({ threadId: id }),
      target.bot === "Chief" ? chiefFor?.(id) : botOf(id),
    ]);
    const matchesBot = target.bot === "Chief"
      ? identity === id && thread.id === id && thread.archivedAt === null && thread.deletedAt === null && thread.visibility === "visible"
      : identity === target.bot;
    if (thread.deletedAt || thread.providerId !== target.provider || !matchesBot || !thread.environmentId) throw new Error("Target thread provider, bot or environment does not match.");
    const environment = await bb.sdk.environments.get({ environmentId: thread.environmentId });
    if (environment.hostId !== target.hostId) throw new Error("Target thread host does not match.");
  }
  async function installedIdentity(target: VerificationTarget) {
    const [config, plugins] = await Promise.all([bb.sdk.system.config(), bb.sdk.plugins.list()]);
    if (!config.primaryHostId || config.primaryHostId !== target.hostId) throw new Error("Plugin install identity is only supported on the server host.");
    const plugin = plugins.plugins.find((item) => item.id === target.pluginId && item.enabled && item.status === "running");
    if (!plugin) throw new Error("Expected plugin is not running.");
    const root = resolve(plugin.rootDir);
    const manifestBytes = await read(target.hostId, resolve(root, "package.json"));
    const manifest = z.object({ bb: z.object({ server: z.string().min(1) }).passthrough() }).passthrough().parse(JSON.parse(manifestBytes.toString("utf8")));
    const entry = resolve(root, manifest.bb.server);
    const bundledEntry = resolve(root, "dist/server.js");
    if (!entry.startsWith(`${root}/`) || (target.installPath !== entry && target.installPath !== bundledEntry)) throw new Error("Install path is not this plugin's server entry or built server bundle.");
    return fileDigest(target.hostId, target.installPath, MAX_INSTALL);
  }
  async function register(threadId: string, target: JobTarget, requireReview = false) {
    return writeJob(threadId, async () => {
      const parsed = jobTarget.parse(target);
      const { installedDigest, revision, ...stable } = parsed;
      const build = installedDigest && revision ? { installedDigest, revision, pinnedAt: Date.now() } : undefined;
      if (await kv.get(PREFIX + threadId) != null) throw new Error("This job is already registered.");
      await kv.set(PREFIX + threadId, { version: 1, registeredAt: Date.now(), target: stable, ...(requireReview ? { review: "pending" } : {}), ...(build ? { build } : {}) });
      refresh();
    });
  }
  async function pinBuild(threadId: string, raw: z.infer<typeof buildIdentity>) {
    return writeJob(threadId, async () => {
      const build = buildIdentity.parse(raw);
      const stored = storedJob.safeParse(await kv.get(PREFIX + threadId));
      if (!stored.success) throw new Error("No valid code job exists for this thread.");
      if (stored.data.build) throw new Error("Build identity is already pinned for this job.");
      await kv.set(PREFIX + threadId, { ...stored.data, build: { ...build, pinnedAt: Date.now() } });
      refresh();
    });
  }
  async function repinBuild(threadId: string, raw: z.infer<typeof buildIdentity>) {
    return writeJob(threadId, async () => {
      const build = buildIdentity.parse(raw);
      const stored = storedJob.safeParse(await kv.get(PREFIX + threadId));
      if (!stored.success || !stored.data.build || !stored.data.review) throw new Error("No reviewed code job with a pinned build exists.");
      const { receipt: _receipt, ...job } = stored.data;
      await kv.set(PREFIX + threadId, { ...job, review: "pending", build: { ...build, pinnedAt: Date.now() } });
      refresh();
    });
  }
  function matches(job: StoredJob, target: VerificationTarget) {
    if (!job.build || job.build.installedDigest !== target.installedDigest || job.build.revision !== target.revision) return false;
    const expected = job.target;
    return expected.provider === target.provider && expected.bot === target.bot && expected.hostId === target.hostId
      && expected.pluginId === target.pluginId && expected.installPath === target.installPath
      && (!expected.targetThreadId || expected.targetThreadId === target.targetThreadId);
  }
  async function submit(threadId: string, raw: unknown) {
    return writeJob(threadId, async () => {
      const receipt = receiptInput.parse(raw);
      const stored = storedJob.safeParse(await kv.get(PREFIX + threadId));
      if (!stored.success) throw new Error("No valid code job exists for this thread.");
      const checkedAt = Date.parse(receipt.checkedAt);
      if (!stored.data.build || checkedAt < Math.max(stored.data.registeredAt, stored.data.build.pinnedAt) || checkedAt > Date.now() + 60_000) throw new Error("Receipt check time must be after the build was pinned and no more than one minute in the future.");
      if (!matches(stored.data, receipt.target)) throw new Error("Receipt target does not match the expected job target.");
      const evidence = await read(receipt.target.hostId, receipt.evidencePath);
      if (hash(evidence) !== receipt.evidenceDigest) throw new Error("Evidence digest does not match the file.");
      if (receipt.kind === "live") await checkTarget(threadId, receipt.target);
      if (receipt.kind === "live" && await installedIdentity(receipt.target) !== receipt.target.installedDigest) {
        throw new Error("Installed build identity does not match the expected digest.");
      }
      // A receipt always matches the pinned build, so a review that passed for this build stays valid.
      await kv.set(PREFIX + threadId, { ...stored.data, receipt: { ...receipt, evidenceCopy: evidence.toString("base64") } });
      refresh();
    });
  }
  /** Identity of the pinned build and the stored receipt, both read from the same record. */
  const identity = (job: StoredJob) => ({
    build: job.build ? hash(Buffer.from(JSON.stringify([job.build.revision, job.build.installedDigest]))) : null,
    receipt: job.receipt ? hash(Buffer.from(JSON.stringify(job.receipt))) : null,
  });
  /** One fresh pass over the receipt: its evidence, and for live receipts the target thread and installed build. */
  async function receiptStatus(threadId: string, job: StoredJob, botOf: BotOf): Promise<"local" | "live" | "unverified"> {
    const receipt = job.receipt;
    if (!receipt || !matches(job, receipt.target)) return "unverified";
    const target = receipt.target;
    try {
      const copy = Buffer.from(receipt.evidenceCopy, "base64");
      if (!copy.length || copy.length > MAX_PROOF || hash(copy) !== receipt.evidenceDigest) return "unverified";
      if (await fileDigest(target.hostId, receipt.evidencePath, MAX_PROOF) !== receipt.evidenceDigest) return "unverified";
      if (receipt.kind === "live") await checkTarget(threadId, target, botOf);
      if (receipt.kind === "live" && await installedIdentity(target) !== target.installedDigest) return "unverified";
      return receipt.kind;
    } catch { return "unverified"; }
  }
  async function stored(threadId: string) {
    const value = await kv.get(PREFIX + threadId);
    return value == null ? null : storedJob.safeParse(value);
  }
  async function status(threadId: string, botOf: BotOf = botFor): Promise<VerificationStatus> {
    const parsed = await stored(threadId);
    if (!parsed) return "plain";
    if (!parsed.success || parsed.data.review === "pending") return "unverified";
    // Historical status only. currentReceipt and review dispatch still require fresh evidence.
    if (parsed.data.review === "passed" && await shipped(threadId, parsed.data.target)) return "live";
    if (!parsed.data.receipt) return "unverified";
    const result = await receiptStatus(threadId, parsed.data, botOf);
    if (result === "unverified" || parsed.data.review !== "passed") return result;
    // The receipt was just checked; the review only needs to cover this same build.
    return await reviewCheck(threadId, identity(parsed.data)) ? result : "unverified";
  }
  /**
   * The receipt checked fresh, ignoring review, with the build identity it belongs to.
   * Null when there is no current receipt. Review uses this at submit, dispatch, verdict and delivery.
   */
  async function currentReceipt(threadId: string) {
    const parsed = await stored(threadId);
    if (!parsed?.success || !parsed.data.receipt || await receiptStatus(threadId, parsed.data, botFor) === "unverified") return null;
    return { ...identity(parsed.data), revision: parsed.data.build?.revision ?? null, review: parsed.data.review ?? null };
  }
  async function codeJobIds(threadIds: readonly string[]) {
    const keys = new Set(await kv.list(PREFIX));
    return threadIds.filter((threadId) => keys.has(PREFIX + threadId));
  }
  async function getJob(threadId: string) {
    const parsed = storedJob.safeParse(await kv.get(PREFIX + threadId));
    if (!parsed.success) return null;
    const { target, build, review, receipt } = parsed.data;
    const evidence = receipt ? { kind: receipt.kind, checkedAt: receipt.checkedAt, evidencePath: receipt.evidencePath, evidenceDigest: receipt.evidenceDigest, description: receipt.description } : null;
    const wasLive = receipt?.kind === "live" && matches(parsed.data, receipt.target)
      && hash(Buffer.from(receipt.evidenceCopy, "base64")) === receipt.evidenceDigest;
    return { threadId, target, wasLive, build: build ?? null, review: review ?? "not_started" as const, evidence };
  }
  async function listJobs() {
    const keys = await kv.list(PREFIX);
    return (await Promise.all(keys.map((key) => getJob(key.slice(PREFIX.length))))).filter((job) => job !== null);
  }
  /** `expected` is the build identity, or the receipt identity for reviews recorded before builds were tracked. */
  async function setReview(threadId: string, review: "pending" | "passed", expected?: string) {
    return writeJob(threadId, async () => {
      const parsed = storedJob.safeParse(await kv.get(PREFIX + threadId));
      if (!parsed.success) throw new Error("No valid code job exists for this thread.");
      const { receipt: receiptId, build: buildId } = identity(parsed.data);
      if (review === "passed" && expected && expected !== receiptId && expected !== buildId) throw new Error("Build changed since review was assigned.");
      await kv.set(PREFIX + threadId, { ...parsed.data, review: z.enum(["pending", "passed"]).parse(review) });
      refresh();
    });
  }
  return {
    register, pinBuild, repinBuild, submit, status, currentReceipt, codeJobIds, getJob, listJobs, setReview,
    digest: (hostId: string, path: string, limit: number) => fileDigest(hostId, path, limit),
    setShippedCheck: (check: typeof shipped) => { shipped = check; },
    setReviewCheck: (check: ReviewCheck) => { reviewCheck = check; },
  };
}
export type VerificationRegistry = ReturnType<typeof createVerificationRegistry>;
