import { FocusComposer } from "./focus-composer";
import { useComposer, useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { setChiefSteps } from "../chief/quiet-chief-store";
import { useStyleSheet } from "../interface/ui-shared";
import { placementToBot, useBotSteps, useSetBotSteps, useThreadBot } from "./bot-steps-app";
import type { chatMenuContract } from "./chat-menu";
import { hasChiefTarget, ThreadBotContext } from "./chat-view-app";
import { SkillPicker } from "./skills/skill-picker";
import { ToolCommands } from "./tool-commands";
import { scopedToolVisibilityCss, toolVisibilityCss, watchWaitingRequests } from "./tool-visibility";

export function ChatControls() {
  const { key, isRunning, scope } = useComposer();
  const sdk = useSdk();
  const rpc = useRpc<typeof chatMenuContract>();
  const threadId = scope.kind === "thread" ? scope.threadId : undefined;
  const shared = useContext(ThreadBotContext);
  const inherited = shared && shared.threadId === threadId ? shared : null;
  const own = useThreadBot(inherited ? undefined : threadId);
  const { bot, loading: botLoading } = inherited ?? own;
  const steps = useBotSteps(bot, { botLoading });
  const setBotSteps = useSetBotSteps();
  const anchorRef = useRef<HTMLDivElement>(null);
  const [scoped, setScoped] = useState<boolean | null>(null);
  const hideTools = !steps.show && !hasChiefTarget();

  useLayoutEffect(() => {
    const scopeEl = anchorRef.current?.closest<HTMLElement>("[data-thread-window]") ?? null;
    setScoped(Boolean(scopeEl));
    if (!scopeEl) return;
    if (hideTools) scopeEl.setAttribute("data-liquid-hide-steps", "");
    else scopeEl.removeAttribute("data-liquid-hide-steps");
    return () => {
      scopeEl.removeAttribute("data-liquid-hide-steps");
    };
  }, [hideTools]);

  useEffect(() => {
    if (!hideTools) return;
    if (!threadId) return watchWaitingRequests();
    return watchWaitingRequests(threadId, async signal => {
      const { rows } = await sdk.threads.timeline({ threadId, deferContent: true, segmentLimit: 20, signal });
      const turns = new Map<string, string>();
      for (const row of rows) {
        if (row.kind === "work" && row.workKind === "command" && row.turnId &&
            row.status === "error" && row.approvalStatus === null) turns.set(row.id, row.turnId);
      }
      return turns;
    }, isRunning ? async signal => {
      // A new run must not hide a previous turn's only failure notice.
      const [event] = await sdk.threads.events.list({ threadId, order: "desc", limit: 1, signal,
        types: ["turn/started", "turn/completed", "system/thread/interrupted"] });
      return event?.type === "turn/started" && event.scope.kind === "turn" ? event.scope.turnId : undefined;
    } : undefined);
  }, [hideTools, sdk, threadId, isRunning]);

  useStyleSheet("liquid-ui-tool-visibility-scoped", scopedToolVisibilityCss, hideTools && scoped === true);
  useStyleSheet("liquid-ui-tool-visibility", toolVisibilityCss, hideTools && scoped === false);

  const handleToolCommand = (hidden: boolean): void | Promise<string | void> => {
    const show = !hidden;
    if (!threadId) {
      setChiefSteps(show);
      return;
    }
    if (!botLoading) {
      if (!bot) {
        setChiefSteps(show);
        return;
      }
      return setBotSteps(bot, show).then(() => undefined, () => "Couldn’t save Show steps. Try again.");
    }
    return (async () => {
      let resolved: string | null = null;
      try {
        const placements = await rpc.call("chatPlacements", { threadIds: [threadId] });
        resolved = placementToBot(placements[threadId]);
      } catch {
        return "Couldn’t save Show steps. Try again.";
      }
      if (!resolved) {
        setChiefSteps(show);
        return;
      }
      try {
        await setBotSteps(resolved, show);
      } catch {
        return "Couldn’t save Show steps. Try again.";
      }
    })();
  };

  return <>
    <div ref={anchorRef} className="hidden" aria-hidden="true" />
    {bot && <FocusComposer key={key} />}
    {isRunning && <div data-chat-working-host="" className="empty:hidden" />}
    <ToolCommands key={key} onChange={handleToolCommand}>
      {run => <SkillPicker run={run} />}
    </ToolCommands>
  </>;
}
