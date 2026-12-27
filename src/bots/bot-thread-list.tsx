import { waitingForInput } from "../decisions/live-asks";
import { useBotProfiles } from "./bot-profile-app";
import { experimental_useRpcQuery as useRpcQuery, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useMemo, useState } from "react";
import { WorkingRing } from "../appearance/working-ring";
import { useRoleContinuationsQuery } from "../chat/chat-view-app";
import { workingTree } from "../chief/quiet-chief-model";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { botWorkOrder, teamContract } from "../team/team";
import { dropCyclicParents, isFailed, isRunning, workingParents } from "../chat/thread-groups";

const SUBTHREAD_DOTS = { needsYou: "#e08a00", result: "#1084fe" } as const;
type Tone = keyof typeof SUBTHREAD_DOTS | "running" | "helpers";
const PAGE = 20;

function rowStatus(thread: PluginSidebarThread, helpersWorking: boolean): { label: string; tone?: Tone; ring?: boolean } {
  if (isRunning(thread)) return { label: "Working", tone: "running", ring: true };
  // Attention and work are independent: amber keeps its place and the ring turns around it.
  if (waitingForInput(thread)) return { label: helpersWorking ? "Needs you, helpers working" : "Needs you", tone: "needsYou", ring: helpersWorking };
  if (helpersWorking) {
    // The ring replaces the mark, but the chat's own outcome stays readable.
    const { label } = rowStatus(thread, false);
    return { label: label ? `${label}, helpers working` : "Helpers working", tone: "helpers", ring: true };
  }
  if (thread.queuedWork === "failed") return { label: "Send failed" };
  if (thread.runtimeStatus === "waiting-for-host") return { label: "Offline" };
  if (isFailed(thread)) return { label: "Stopped" };
  if (thread.isUnread) return { label: "Unread", tone: "result" };
  return { label: "" };
}

// Page by activity, bringing along the ancestors of each match. A busy
// descendant lifts its branch without pulling in every old sibling. A chat whose
// helpers are working is always included, or its ring could sit on a later page.
function threadPage<T extends { threadId: string; ring?: boolean }>(rows: T[], limit: number, byId: ReadonlyMap<string, T>, parents: ReadonlyMap<string, string>) {
  const page = new Map<string, T>();
  for (const row of rows.filter(({ ring }, index) => index < limit || ring)) {
    if (page.has(row.threadId)) continue;
    const chain: T[] = [];
    let current: T | undefined = row;
    while (current && !page.has(current.threadId)) {
      chain.push(current);
      current = byId.get(parents.get(current.threadId) ?? "");
    }
    for (const item of chain.reverse()) page.set(item.threadId, item);
  }
  return workingTree([...page.values()], id => parents.get(id));
}

/** Chats with a helper working below them, whichever bot the helper belongs to. */
export function useWorkingParents(threads: readonly PluginSidebarThread[]): ReadonlySet<string> {
  const { data: lineage } = useSharedNullRpcQuery(teamContract, "listLineage");
  const { data: continuations } = useRoleContinuationsQuery();
  return useMemo(() => workingParents(threads, lineage?.edges, continuations, lineage?.optedOut), [threads, lineage, continuations]);
}

export function BotThreadList({ name, threads, allThreads, activeThreadId, onOpen }: {
  name: string; threads: readonly PluginSidebarThread[]; allThreads: readonly PluginSidebarThread[]; activeThreadId: string | null; onOpen: (threadId: string) => void;
}) {
  const { displayName } = useBotProfiles();
  const label = displayName(name);
  const lineage = useSharedNullRpcQuery(teamContract, "listLineage");
  const history = useRpcQuery({ contract: teamContract, method: "agentHistory", input: { name, summaries: false } });
  const continuations = useRoleContinuationsQuery();
  const helpersWorking = useWorkingParents(allThreads);
  const [limit, setLimit] = useState(PAGE);
  const descriptionPrefix = useId();
  const own = new Set(threads.map((thread) => thread.id));
  const known = new Map(allThreads.map((thread) => [thread.id, thread]));
  const live = [...threads].filter((thread) => !thread.isHidden && !thread.isArchived).sort(botWorkOrder);
  const continuationsReady = continuations.data !== undefined || continuations.error != null;
  const earlier = continuationsReady ? (history.data?.threads ?? []).filter((row) => {
    const current = known.get(row.threadId);
    const latest = continuations.data?.[row.threadId];
    return !own.has(row.threadId) && !current?.isHidden && !(current && !current.isArchived) && (!latest || latest === row.threadId);
  }).sort((a, b) => Number(a.archived) - Number(b.archived) || b.updatedAt - a.updatedAt || a.threadId.localeCompare(b.threadId)) : [];
  const rows = [
    ...live.map((thread) => ({ threadId: thread.id, title: thread.displayTitle, archived: false, ...rowStatus(thread, helpersWorking.has(thread.id)) })),
    ...earlier.map((row) => ({ threadId: row.threadId, title: row.title, archived: row.archived, label: row.archived ? "Archived" : "", tone: undefined, ring: false })),
  ];
  const activeIndex = activeThreadId ? rows.findIndex((row) => row.threadId === activeThreadId) : -1;
  useEffect(() => {
    if (activeIndex >= limit) setLimit(Math.ceil((activeIndex + 1) / PAGE) * PAGE);
  }, [activeIndex, limit]);
  const byId = new Map(rows.map(row => [row.threadId, row]));
  const parents = new Map<string, string>();
  for (const { threadId } of rows) {
    const originalParent = known.get(threadId)?.parentThreadId ?? lineage.data?.edges[threadId];
    const parent = originalParent && (continuations.data?.[originalParent] ?? originalParent);
    if (parent && byId.has(parent)) parents.set(threadId, parent);
  }
  dropCyclicParents(parents);
  const page = threadPage(rows, limit, byId, parents);
  return (
    <div className="ml-6 border-l border-sidebar-border pl-2" aria-label={`${label} thread list`}>
      {rows.length === 0 && <p className="px-2 py-2 text-xs text-muted-foreground">{history.error ? "Couldn’t load earlier threads." : history.data ? "No threads yet" : "Loading threads…"}</p>}
      <ul className="m-0 list-none p-0" aria-label={`${label} threads`}>
        {page.map(({ row, depth }) => {
          const parent = byId.get(parents.get(row.threadId) ?? "");
          const branch = depth ? "\u3000".repeat(Math.min(depth - 1, 3)) + "└ " : "";
          // Focus uses the button title as the text of its compact drawer.
          const title = [branch + row.title, row.label].filter(Boolean).join(" · ");
          const descriptionId = parent ? `${descriptionPrefix}-${row.threadId}` : undefined;
          return (
            <li key={row.threadId} style={{ paddingInlineStart: Math.min(depth, 4) * 12 }}>
              <button type="button" data-roster-subthread={row.threadId} data-thread-depth={depth}
                aria-current={row.threadId === activeThreadId ? "page" : undefined} aria-describedby={descriptionId} title={title} onClick={() => onOpen(row.threadId)}
                className={`flex min-h-11 w-full min-w-0 flex-wrap items-center gap-x-2 rounded-lg px-2 text-left text-xs outline-none hover:bg-sidebar-accent/50 focus-visible:ring-2 focus-visible:ring-sidebar-ring sm:min-h-8 ${row.threadId === activeThreadId ? "bg-sidebar-accent font-medium" : row.archived ? "text-muted-foreground" : "text-sidebar-foreground/85"}`}>
                {depth > 0 && <span aria-hidden className="self-start pt-1.5 text-muted-foreground">└</span>}
                {row.tone && (row.ring || row.tone === "running" || row.tone === "helpers"
                  ? <span aria-hidden data-subthread-dot={row.tone} className="shrink-0">{row.tone === "needsYou" ? <WorkingRing className="-mx-0.5 size-3.5" core={SUBTHREAD_DOTS.needsYou} /> : <WorkingRing />}</span>
                  : <span aria-hidden data-subthread-dot={row.tone} className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: SUBTHREAD_DOTS[row.tone] }} />)}
                <span className="min-w-0 flex-1" style={{ whiteSpace: "normal", overflowWrap: "anywhere", paddingBlock: 5 }}>
                  {row.title}
                </span>
                {/* Longer words sit under the title, which is narrow in this list. */}
                {row.label && <span className={`shrink-0 text-[10px] text-muted-foreground ${row.ring && row.tone !== "running" ? "-mt-1 basis-full pb-1.5 pl-[18px]" : ""}`}>{row.label}</span>}
              </button>
              {parent && <span id={descriptionId} className="sr-only">Subthread of {parent.title}</span>}
            </li>
          );
        })}
      </ul>
      {history.error && rows.length > 0 && <p className="px-2 py-1 text-xs text-muted-foreground">Couldn’t load earlier threads.</p>}
      {page.length < rows.length && <button type="button" onClick={() => setLimit((value) => Math.max(page.length, value) + PAGE)} className="min-h-11 rounded-lg px-2 text-xs text-muted-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring sm:min-h-8">Show more threads</button>}
    </div>
  );
}
