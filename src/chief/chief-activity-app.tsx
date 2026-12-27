import {
  experimental_useRpcMutation as useRpcMutation,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  type PluginAppBuilder,
} from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { CHIEF_VIEW_PATH, useCoordinator } from "../chat/chat-view-app";
import { labelFor } from "../routing/model-labels";
import { roleSwitchContract } from "../bots/role-switch";
import { helperNeedsYou, isFailed, isRunning } from "../chat/thread-groups";
import { useAsyncAction } from "../interface/ui-shared";
import { ActivityFace, listClass, rowClass } from "../activity/activity-list";
import { useRunningAgentRows } from "../activity/running-agents-widget";
import { OpenWorkSection } from "../activity/open-work-app";
import { ParentBoard } from "../team/parent-board-app";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { teamContract } from "../team/team";

/** Where the one "Activity" entry under the Chief leads. */
export const CHIEF_ACTIVITY_PATH = "chief-activity";

/**
 * Everything around the Chief that isn't the conversation itself: the helpers
 * it started (with anything that needs you first) and its earlier chats from
 * model switches, which can be brought back. Opened on demand, so the Chief
 * reads as one Chief and one chat.
 */
export function ChiefActivity() {
  const mode = useSharedNullRpcQuery(teamContract, "getSimpleMode");
  const chiefId = mode.data?.chiefThreadId ?? null;
  const live = useRunningAgentRows({ enabled: !!chiefId, ticking: false });
  const { earlier } = useCoordinator();
  return (
    <div className="mx-auto w-full min-w-0 max-w-[640px] px-4 py-5" data-chief-activity="">
      {!chiefId ? <>
        <h1 className="m-0 text-[15px] font-semibold tracking-tight">Activity</h1>
        <p className="mt-2 text-xs text-muted-foreground">{mode.isLoading ? "Loading…" : mode.error ? "Couldn’t load activity." : "There’s no Chief yet."}</p>
      </> : <ParentBoard key={chiefId} threadId={chiefId} variant="page" renderPage={helpers =>
        <OpenWorkSection helpers={helpers} live={live} hasHistory={earlier.length > 0} history={
          <section aria-label="Chief history">
            <h2 className="m-0 mb-2 px-1 text-[13px] font-medium">Chief history</h2>
            <ChiefHistory />
          </section>
        } />
      } />}
    </div>
  );
}

type Part = ReturnType<typeof useCoordinator>["chain"][number];

/**
 * The Chief's linked chat, part by part: the one working now, then earlier parts.
 * "Bring back" continues the Chief on that part's model, like the composer's picker.
 * Nothing is archived.
 */
export function ChiefHistory() {
  const navigate = useBbNavigate();
  const { threads } = useSidebarThreads();
  const { current, earlier } = useCoordinator();
  const mutation = useRpcMutation({ contract: roleSwitchContract, method: "switchRoleModel" });
  const action = useAsyncAction<string | null>(null);
  const [confirm, setConfirm] = useState<Part | null>(null);
  const live = (id: string) => threads.find((thread) => thread.id === id);
  const open = (threadId: string) => navigate.toPluginPanel(CHIEF_VIEW_PATH, { subPath: threadId === current?.threadId ? "" : threadId });
  const runSwitch = (part: Part) => action.run(async () => {
    if (!current || !part.providerId || !part.model) throw new Error("That chat’s model isn’t known, so it can’t be brought back.");
    await mutation.mutate({ threadId: current.threadId, providerId: part.providerId, model: part.model });
    setConfirm(null);
    navigate.toPluginPanel(CHIEF_VIEW_PATH);
  }, () => "Couldn’t switch chats. Try again.");
  const busy = mutation.isPending || action.busy;
  return (
    <div className="w-full" data-chief-history-panel="">
      <ul className={listClass} aria-label="Chief threads" data-chief-history="">
        {current && (
          <li>
            <button type="button" onClick={() => open(current.threadId)} className={`${rowClass} w-full`}>
              <ActivityFace bot="Chief" />
              <span className="min-w-0 flex-1 truncate font-medium">{live(current.threadId)?.displayTitle ?? "Chief"}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground">Active</span>
            </button>
          </li>
        )}
        {[...earlier].reverse().map((part) => {
          const thread = live(part.threadId);
          // An earlier part that needs the user or failed is called out, never hidden.
          const attention = thread && (helperNeedsYou(thread) || isFailed(thread)) ? "Needs you" : thread && isRunning(thread) ? "Running" : null;
          return (
            <li key={part.threadId} className="flex min-w-0 items-center" data-earlier-chief={part.threadId}>
              <button type="button" onClick={() => open(part.threadId)} className={`${rowClass} flex-1 text-foreground/80`}>
                <ActivityFace bot="Chief" tone={attention === "Needs you" ? "needsYou" : attention === "Running" ? "running" : "idle"} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{thread?.displayTitle ?? "Earlier chat"}</span>
                  <span className="block truncate text-[11px] text-muted-foreground">{attention ?? labelFor(part.providerId, part.model)}</span>
                </span>
              </button>
              {part.providerId && part.model && (
                <button type="button" onClick={() => { action.setError(null); setConfirm(part); }} className="ml-0.5 min-h-11 shrink-0 rounded-full px-2 text-[11px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8">
                  Bring back
                </button>
              )}
            </li>
          );
        })}
        {earlier.length === 0 && <li className="px-3 py-3 text-[12px] text-muted-foreground">No earlier chats yet.</li>}
      </ul>
      {confirm && (
        <div role="group" aria-label="Confirm Chief switch" className="mt-1 rounded-xl border border-border bg-popover p-3 text-xs shadow-sm">
          <p className="m-0 leading-4">Continue the Chief on <span className="font-medium">{labelFor(confirm.providerId, confirm.model)}</span>? Helpers and open questions move with it, and this chat stays in history.</p>
          <div className="mt-2 flex gap-1">
            <button type="button" disabled={busy} onClick={() => void runSwitch(confirm)} className="min-h-11 rounded-full bg-foreground px-3 font-medium text-background outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60 sm:min-h-8">
              {busy ? "Switching…" : "Switch"}
            </button>
            <button type="button" disabled={busy} onClick={() => { setConfirm(null); action.setError(null); }} className="min-h-11 rounded-full px-3 text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8">Cancel</button>
          </div>
          {action.error && <p className="m-0 mt-1.5 text-destructive" role="alert">{action.error}</p>}
        </div>
      )}
    </div>
  );
}

export function registerChiefActivity(app: PluginAppBuilder) {
  app.slots.navPanel({ id: "chief-activity", title: "Activity", icon: "ListTodo", path: CHIEF_ACTIVITY_PATH, component: ChiefActivity, experimental_hideFromNavigation: true });
}
