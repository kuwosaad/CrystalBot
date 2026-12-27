import { waitingForInput } from "../decisions/live-asks";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

type ResultState = Pick<PluginSidebarThread,
  "activity" | "isArchived" | "createdAt" | "hasPendingInteraction" | "indicator" | "isUnread" |
  "latestAttentionAt" | "runtimeStatus" | "status"
>;

export function finishedUnreadAt(thread: ResultState): number | null {
  if (
    !thread.isUnread ||
    waitingForInput(thread) ||
    thread.status !== thread.runtimeStatus ||
    Object.values(thread.activity).some((count) => count > 0)
  ) return null;

  if (thread.status === "error" && thread.indicator === "unread-error") {
    return thread.latestAttentionAt;
  }

  // A never-run idle chat can be marked unread at its creation timestamp.
  if (
    thread.status === "idle" &&
    thread.indicator === "unread-success" &&
    thread.latestAttentionAt > thread.createdAt
  ) return thread.latestAttentionAt;

  return null;
}

/** The sidebar exposes thread-level attention, not which individual message is unread. */
export function unseenUpdateAt(thread: ResultState): number | null {
  // An approval or question still needs an answer after the user has viewed it.
  if (waitingForInput(thread)) return thread.latestAttentionAt;

  const finishedAt = finishedUnreadAt(thread);
  if (finishedAt !== null) return finishedAt;

  // Work can receive unread progress before it reaches a terminal status.
  // A new, unvisited thread has no update beyond its creation timestamp.
  if (
    thread.isUnread &&
    thread.latestAttentionAt > thread.createdAt &&
    thread.status !== "idle" &&
    thread.status !== "error"
  ) return thread.latestAttentionAt;

  return null;
}
