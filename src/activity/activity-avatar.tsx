import { useSdk, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import { AgentAvatar, type AgentAvatarProps } from "../appearance/avatar-motion";

type Activity = Pick<PluginSidebarThread, "id" | "runtimeStatus" | "experimental_statusChangedAt" | "hasPendingInteraction" | "queuedWork">;

// Unread can refer to another chat, and stopping also ends in idle. Confirm just
// the last turn of the same chat after seeing it run. Never fetch on mount.
export function ActivityAvatar({ thread, ...props }: Omit<AgentAvatarProps, "successAt"> & { thread?: Activity }) {
  const sdk = useSdk();
  const automatic = !props.expression && !props.avatar;
  const id = automatic ? thread?.id : undefined;
  const status = thread?.runtimeStatus;
  const changedAt = thread?.experimental_statusChangedAt;
  const ready = status === "idle" && thread?.queuedWork === "none" && !thread.hasPendingInteraction &&
    (props.dot.tone === "idle" || props.dot.label === "New result");
  const running = useRef<{ id: string; since: number } | null>(null);
  const [outcome, setOutcome] = useState<{ id: string; changedAt: number; successAt?: number }>();
  useEffect(() => {
    const previous = running.current;
    running.current = id && status === "active" && changedAt ? { id, since: changedAt } : null;
    setOutcome(undefined);
    if (!id || !ready || previous?.id !== id || !changedAt || changedAt <= previous.since) return;
    const request = new AbortController();
    void sdk.threads.events.list({
      threadId: id, order: "desc", limit: 1, signal: request.signal,
      types: ["turn/completed", "turn/started", "system/thread/interrupted"],
    }).then(([event]) => {
      if (request.signal.aborted || event?.type !== "turn/completed" || event.createdAt < previous.since) return;
      if (event.data.status === "completed") setOutcome({ id, changedAt, successAt: event.createdAt });
      if (event.data.status === "failed") setOutcome({ id, changedAt });
    }).catch(() => { /* An unavailable outcome stays quiet. */ });
    return () => request.abort();
  }, [sdk, id, status, changedAt, ready]);

  const failed = automatic && props.dot.tone !== "running" && !thread?.hasPendingInteraction &&
    (status === "error" || thread?.queuedWork === "failed");
  const settled = ready && outcome && outcome.id === id && outcome.changedAt === changedAt ? outcome : undefined;
  return <AgentAvatar key={thread?.id} {...props}
    mood={failed || (settled && settled.successAt === undefined) ? "error" : props.mood}
    successAt={settled?.successAt} />;
}
