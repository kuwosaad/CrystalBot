import { useSdk, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import { AgentAvatar, type AgentAvatarProps } from "../appearance/avatar-motion";

type Activity = Pick<PluginSidebarThread, "id" | "runtimeStatus" | "experimental_statusChangedAt" | "hasPendingInteraction" | "queuedWork">;

// Unread can refer to another chat, and stopping also ends in idle. Confirm just
// the last turn of the same chat after seeing it run. Never fetch on mount.
export function ActivityAvatar({ thread, ...props }: Omit<AgentAvatarProps, "successAt"> & { thread?: Activity }) {
  const sdk = useSdk();
  const automatic = !props.eyes && !props.avatar;
  const id = automatic ? thread?.id : undefined;
  const status = thread?.runtimeStatus;
  const changedAt = thread?.experimental_statusChangedAt;
  const running = useRef<{ id: string; since: number } | null>(null);
  const [successAt, setSuccessAt] = useState<number>();
  useEffect(() => {
    const previous = running.current;
    running.current = id && status === "active" && changedAt ? { id, since: changedAt } : null;
    setSuccessAt(undefined);
    if (!id || status !== "idle" || previous?.id !== id || !changedAt || changedAt <= previous.since) return;
    const request = new AbortController();
    void sdk.threads.events.list({
      threadId: id, order: "desc", limit: 1, signal: request.signal,
      types: ["turn/completed", "turn/started", "system/thread/interrupted"],
    }).then(([event]) => {
      if (!request.signal.aborted && event?.type === "turn/completed" &&
          event.data.status === "completed" && event.createdAt >= previous.since) {
        setSuccessAt(event.createdAt);
      }
    }).catch(() => { /* An unavailable outcome stays quiet. */ });
    return () => request.abort();
  }, [sdk, id, status, changedAt]);

  const failed = automatic && props.dot.tone !== "running" && !thread?.hasPendingInteraction &&
    (status === "error" || thread?.queuedWork === "failed");
  const ready = status === "idle" && thread?.queuedWork === "none" && !thread.hasPendingInteraction &&
    (props.dot.tone === "idle" || props.dot.label === "New result");
  return <AgentAvatar {...props} mood={failed ? "error" : props.mood} successAt={ready ? successAt : undefined} />;
}
