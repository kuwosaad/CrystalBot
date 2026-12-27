import type { BbPluginApi } from "@get-bb/plugin-sdk";

const warmThreshold = 150_000;
const hardThreshold = 300_000;
// Compact while idle before the provider has to compact mid-turn: leave a fifth of the window free.
const hardShare = 0.8;
const attemptCooldown = 10 * 60_000;
const keyPrefix = "role-context-compaction:";

type Usage = NonNullable<Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["context"]>>["usage"]>;
/**
 * Older records, and attempts whose compaction call failed, hold only the time.
 * The reading is added once BB accepts the compaction.
 */
type Attempt = number | { at: number; usedTokens?: number };

/**
 * The thresholds for this chat's model, or null when its capacity is unknown.
 * Both fixed limits are capped by the smallest reported capacity, so a model
 * with a smaller window (or an earlier provider auto-compaction point) can't
 * sit below a limit it never reaches.
 */
export function compactionLimits(usage: Usage): { warm: number; hard: number } | null {
  const reported = [usage.modelContextWindow, usage.snapshot?.contextWindowTokens, usage.snapshot?.autoCompactAtTokens]
    .filter((tokens): tokens is number => typeof tokens === "number" && Number.isFinite(tokens) && tokens > 0);
  if (reported.length === 0) return null;
  const hard = Math.min(hardThreshold, Math.floor(Math.min(...reported) * hardShare));
  return { warm: Math.min(warmThreshold, hard), hard };
}

export function registerContextPolicy(bb: BbPluginApi, deps: { policy(threadId: string): Promise<"chief" | "bot" | null> }) {
  const inFlight = new Set<string>();

  async function consider(threadId: string) {
    if (inFlight.has(threadId)) return;
    inFlight.add(threadId);
    try {
      const policy = await deps.policy(threadId);
      if (!policy) return;
      const now = Date.now();
      const key = keyPrefix + threadId;
      const last = await bb.storage.kv.get<Attempt>(key);
      const lastAt = typeof last === "number" ? last : last?.at;
      if (typeof lastAt === "number" && now - lastAt < attemptCooldown) return;
      const { usage } = await bb.sdk.threads.context({ threadId });
      if (!usage || usage.estimated) return;
      // The same reading as the last attempt means no turn has run since; compacting again would repeat it.
      if (typeof last === "object" && last?.usedTokens === usage.usedTokens) return;
      const limits = compactionLimits(usage);
      if (!limits) return;
      const warm = usage.compactionOfferAt !== undefined && Date.parse(usage.compactionOfferAt) > now;
      // The Chief follows the same limits as every bot. A lower Chief-only limit compacted it every few minutes.
      if (usage.usedTokens < limits.warm || (!warm && usage.usedTokens < limits.hard)) return;
      const thread = await bb.sdk.threads.get({ threadId });
      if (thread.status !== "idle" || thread.archivedAt !== null || thread.deletedAt !== null || thread.queuedMessageCount > 0) return;
      await bb.storage.kv.set(key, { at: now } satisfies Attempt);
      await bb.sdk.threads.compact({ threadId });
      await bb.storage.kv.set(key, { at: now, usedTokens: usage.usedTokens } satisfies Attempt);
    } finally {
      inFlight.delete(threadId);
    }
  }

  bb.events.on("thread.idle", ({ thread }) => {
    void consider(thread.id).catch((error: unknown) => bb.log.warn(`Bot context compaction for ${thread.id}: ${String(error)}`));
  });
}
