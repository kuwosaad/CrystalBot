import {
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useId, useState } from "react";
import { useMotionLevel } from "../appearance/motion";
import { useChiefSteps } from "../chief/quiet-chief-store";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { createExternalStore, SwitchTrack } from "../interface/ui-shared";
import type { Placement } from "../team/team-lineage";
import { botStepsContract, normalizeBotStepsKey } from "./bot-steps";
import { chatMenuContract } from "./chat-menu";

type OptimisticEntry = { show: boolean; seq: number };
const optimisticSteps = createExternalStore<Record<string, OptimisticEntry>>({});
const beforeChangeListeners = new Set<(roleKey: string) => void>();
let nextSeq = 1;

export function subscribeBotSteps(listener: (roleKey: string) => void): () => void {
  beforeChangeListeners.add(listener);
  return () => {
    beforeChangeListeners.delete(listener);
  };
}

export function resetOptimisticBotSteps() {
  optimisticSteps.set({});
}

export function placementToBot(placement: Placement | undefined): string | null {
  if (!placement) return null;
  if (placement.kind === "agent") return placement.agent;
  if (placement.kind === "chief" || placement.kind === "chief-helper") return "Chief";
  return null;
}

export function useThreadBot(threadId: string | undefined): { bot: string | null; loading: boolean } {
  const query = useRpcQuery({
    contract: chatMenuContract,
    method: "chatPlacements",
    input: { threadIds: threadId ? [threadId] : [] },
    enabled: Boolean(threadId),
  });
  const loading = Boolean(threadId) && Boolean(query.isLoading) && query.data === undefined;
  const bot = threadId ? placementToBot(query.data?.[threadId]) : null;
  return { bot, loading };
}

export function useBotSteps(
  botName: string | null | undefined,
  options?: { botLoading?: boolean },
): { show: boolean; loading: boolean; error: unknown } {
  const query = useSharedNullRpcQuery(botStepsContract, "listBotSteps");
  const optimistic = optimisticSteps.use();
  const browserSteps = useChiefSteps();
  const stepsLoading = Boolean(query.isLoading) && query.data === undefined;
  const loading = Boolean(options?.botLoading) || stepsLoading;

  if (loading) {
    return { show: false, loading: true, error: query.error };
  }

  const key = botName?.trim() ? normalizeBotStepsKey(botName) : null;
  if (!key) {
    return { show: browserSteps, loading: false, error: query.error };
  }

  const pending = optimistic[key];
  if (pending !== undefined) {
    return { show: pending.show, loading: false, error: query.error };
  }

  const saved = query.data?.[key];
  return {
    show: typeof saved === "boolean" ? saved : browserSteps,
    loading: false,
    error: query.error,
  };
}

export function useSetBotSteps() {
  const query = useSharedNullRpcQuery(botStepsContract, "listBotSteps");
  const mutation = useRpcMutation({ contract: botStepsContract, method: "setBotSteps" });

  return useCallback(async (role: string, show: boolean) => {
    const key = normalizeBotStepsKey(role);
    const seq = nextSeq++;
    for (const listener of beforeChangeListeners) listener(key);
    optimisticSteps.update((current) => ({ ...current, [key]: { show, seq } }));
    try {
      await mutation.mutate({ role, show });
      try {
        await query.refetch();
      } catch {
        // Live invalidation will refresh the shared query if refetch fails.
      }
      optimisticSteps.update((current) => {
        if (current[key]?.seq !== seq) return current;
        const { [key]: _removed, ...rest } = current;
        return rest;
      });
    } catch (error) {
      optimisticSteps.update((current) => {
        if (current[key]?.seq !== seq) return current;
        const { [key]: _removed, ...rest } = current;
        return rest;
      });
      throw error;
    }
  }, [mutation, query]);
}

export function ShowStepsSwitch({ role }: { role: string }) {
  const switchId = useId();
  const descId = useId();
  const motion = useMotionLevel();
  const animate = motion === "full";
  const steps = useBotSteps(role);
  const setBotSteps = useSetBotSteps();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function toggle() {
    if (saving || steps.loading) return;
    const next = !steps.show;
    setError("");
    setSaving(true);
    try {
      await setBotSteps(role, next);
    } catch {
      setError("Couldn’t save Show steps. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid min-w-0 gap-1.5" data-show-steps-switch="">
      <div className="flex min-h-11 items-center justify-between gap-3 sm:min-h-8">
        <label htmlFor={switchId} className="cursor-pointer select-none text-[13px] font-medium text-foreground">
          Show steps
        </label>
        <button
          id={switchId}
          type="button"
          role="switch"
          aria-checked={steps.show}
          aria-describedby={descId}
          aria-busy={steps.loading || saving ? true : undefined}
          disabled={steps.loading || saving}
          onClick={() => void toggle()}
          className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-end gap-2 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50 sm:min-h-8"
        >
          <span aria-hidden="true" className="text-xs text-muted-foreground">{steps.show ? "On" : "Off"}</span>
          <SwitchTrack on={steps.show} animate={animate} />
        </button>
      </div>
      <p id={descId} className="m-0 text-xs text-muted-foreground">
        See what this bot reads, searches and runs while it works.
      </p>
      {error && <p role="alert" className="m-0 text-xs text-destructive">{error}</p>}
    </div>
  );
}
