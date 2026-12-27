import type { ActivityHelpers } from "../team/parent-board-app";
import type { ActivityItem } from "./activity-list";
import type { OpenWorkCodeStep, OpenWorkSnapshot } from "./open-work-contract";
import type { RunningAgentRow } from "./running-progress-contract";

const steps: Record<OpenWorkCodeStep, string> = {
  "awaiting-build": "Waiting for build",
  "awaiting-receipt": "Waiting for local checks",
  "awaiting-review": "Waiting for review",
  "review-findings": "Needs review fixes",
  "review-blocked": "Review needs attention",
  "awaiting-live-verification": "Ready to check live",
  "receipt-mismatch": "Checks don’t match · Check again",
  "status-unknown": "Needs a fresh check",
};

function scheduledTime(ms: number | null) {
  if (ms == null) return "Time pending";
  return new Date(ms).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }) + " IST";
}

export function activityGroups(snapshot?: OpenWorkSnapshot, helpers?: ActivityHelpers, live: RunningAgentRow[] = []) {
  const visible = (item: { threadId: string | null }) => !item.threadId || !helpers?.withheld.has(item.threadId);
  const groups = snapshot?.groups;
  const needsYou = new Map<string, ActivityItem>();
  const running = new Map<string, ActivityItem>();
  const stopped = new Map<string, ActivityItem>();
  const code = new Map<string, ActivityItem>();
  const earlier: ActivityItem[] = [];
  for (const item of groups?.needsYou.filter(visible) ?? []) {
    const status = [item.label, item.count > 1 && `${item.count} waiting`, item.uncertain && "Delivery unconfirmed"].filter(Boolean).join(" · ");
    needsYou.set(item.threadId, { ...item, id: item.threadId, status });
  }
  for (const item of live.filter(visible)) {
    running.set(item.threadId, { ...item, id: item.threadId, bot: item.agentKey, title: item.jobTitle || item.label, status: "Working" });
  }
  for (const item of groups?.stopped.filter(visible) ?? []) {
    const reason = item.kind === "failed" ? "Failed" : item.reason === "manual-stop" ? "Stopped manually"
      : item.reason === "host-removed" ? "Computer disconnected" : item.reason?.endsWith("-restarted") ? "Interrupted by a restart" : "Interrupted";
    stopped.set(item.threadId, { ...item, id: item.threadId, status: item.codeStep ? `${reason} · ${steps[item.codeStep]}` : reason });
  }
  for (const item of groups?.code.filter(visible) ?? []) {
    const older = item.supersededCount;
    const status = steps[item.step] + (older ? ` · ${older} older attempt${older === 1 ? "" : "s"}` : "");
    code.set(item.threadId, { ...item, id: item.threadId, status });
  }
  const scheduled = groups?.scheduled.filter(visible).map(item => {
    const label = item.kind === "automation" ? (item.label === "One-shot reminder" ? "Reminder" : "Repeats")
      : item.count > 1 ? `${item.count} messages` : null;
    return { ...item, status: [label, scheduledTime(item.nextRunAt)].filter(Boolean).join(" · ") };
  }) ?? [];

  // Keep the helper's inline answers, even when the same decision appears in open work.
  for (const { child, bot, group, details, actions } of helpers?.rows ?? []) {
    const id = child.id;
    const item = { id, threadId: id, updatedAt: child.updatedAt, title: child.displayTitle, bot, actions };
    if (group === "needsYou" || needsYou.has(id)) {
      const status = details?.retry?.kind === "decline" ? "Usage limit reached · Won’t restart automatically" : "Waiting for you";
      needsYou.set(id, { ...item, status, ...needsYou.get(id), actions });
    } else if (group === "running" || running.has(id)) {
      running.set(id, { ...item, status: "Working", ...running.get(id), actions });
    } else if (group === "stopped" || stopped.has(id)) {
      const status = child.runtimeStatus === "waiting-for-host" ? "Waiting for the computer" : "Failed";
      const retry = details?.retry;
      const saved = stopped.get(id);
      const resume = retry?.kind === "retry" ? ` · Resumes at ${scheduledTime(retry.at)}` : "";
      stopped.set(id, { ...item, ...saved, status: (saved?.status ?? status) + resume });
    } else if (group === "doneToday" || group === "earlier") {
      if (!code.has(id)) earlier.push({ ...item, status: details?.summary || "Earlier chat" });
    } else {
      const status = group === "review" ? "Waiting for review" : group === "reviewChanges" ? "Needs review fixes"
        : group === "reviewBlocked" ? "Review needs attention" : "Needs a fresh check";
      code.set(id, { ...item, status, ...code.get(id), actions });
    }
  }
  for (const id of needsYou.keys()) running.delete(id);
  for (const id of [...needsYou.keys(), ...running.keys()]) stopped.delete(id);
  const newest = (a: ActivityItem, b: ActivityItem) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
  return { needsYou: [...needsYou.values()].sort(newest), running: [...running.values()], stopped: [...stopped.values()].sort(newest),
    code: [...code.values()].sort(newest), scheduled, earlier: earlier.sort(newest) };
}
