import type { ManualDecision } from "./manual-decisions-contract";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

// A native interaction can suspend a turn. Saved questions have no such
// lifecycle, so only show those created during the current active turn.
export function canAnswer(status: string, runtime: string) {
  return (status === "active" || status === "idle") && (runtime === "active" || runtime === "idle");
}

// These server notices deliberately start no turn. Reserve their keys from team ask.
export function isSystemNotice(key: string) {
  return /^(slip-blocked|helper-batch-unconfirmed|rate-limit-chief|incident-held|incident-delivery):/.test(key);
}

type SavedAsk = Pick<ManualDecision, "key" | "state" | "createdAt">;

export function waitingForAnswer(status: string, runtime: string, changedAt: number, row: SavedAsk) {
  return row.state === "open" && status === "active" && canAnswer(status, runtime) && row.createdAt >= (changedAt ?? 0);
}

export function liveManualAsk(status: string, runtime: string, changedAt: number, row: SavedAsk) {
  // Keep delivery recovery reachable until the user can check the chat.
  if (row.state !== "open" || isSystemNotice(row.key)) return true;
  return waitingForAnswer(status, runtime, changedAt, row);
}

export function hasSavedQuestion(thread: object) {
  return "hasSavedQuestion" in thread && thread.hasSavedQuestion === true;
}

export function waitingForInput(thread: Pick<PluginSidebarThread, "status" | "runtimeStatus" | "hasPendingInteraction" | "isArchived">) {
  return !thread.isArchived && (thread.hasPendingInteraction || hasSavedQuestion(thread)) && canAnswer(thread.status, thread.runtimeStatus);
}
