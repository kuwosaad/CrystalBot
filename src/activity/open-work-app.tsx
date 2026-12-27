import { experimental_useRpcQuery as useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useMemo, useState, type ReactNode } from "react";
import type { ActivityHelpers } from "../team/parent-board-app";
import { activityGroups } from "./activity-groups";
import { ActivityGroup, quietClass } from "./activity-list";
import { openWorkContract, type OpenWorkGroup } from "./open-work-contract";
import type { RunningAgentRow } from "./running-progress-contract";

const tabs = ["Now", "Open work", "History"] as const;
type Tab = typeof tabs[number];
const limit = 100;
const newest = { rowOffset: 0, threadOffset: 0, eventsCursor: 0 };

type Props = {
  helpers?: ActivityHelpers;
  live?: { rows: RunningAgentRow[]; loading: boolean; failed: boolean; refetch: () => Promise<unknown> };
  history?: ReactNode;
  hasHistory?: boolean;
};

/** A single read-only snapshot for the two work tabs. Changing tabs never restarts a chat. */
export function OpenWorkSection({ helpers, live, history, hasHistory }: Props) {
  const [tab, setTab] = useState<Tab>("Now");
  const [page, setPage] = useState(newest);
  const { rowOffset, threadOffset, eventsCursor } = page;
  const input = useMemo(() => ({ limit, rowOffset, threadOffset, eventsCursor }), [rowOffset, threadOffset, eventsCursor]);
  const query = useRpcQuery({ contract: openWorkContract, method: "getOpenWork", input });
  const snapshot = query.error ? undefined : query.data;
  const groups = activityGroups(snapshot, helpers, live?.rows);
  const { needsYou, running, stopped, code, scheduled, earlier } = groups;
  const older = threadOffset > 0 || eventsCursor > 0;
  const partial = snapshot && (snapshot.truncated.threads || snapshot.truncated.events ||
    Object.entries(snapshot.sources).some(([name, source]) => name !== "automations" && source.status !== "ok"));
  const incomplete = partial || live?.failed || helpers?.notice;
  const loading = query.isLoading || live?.loading;
  const quiet = !running.length && !needsYou.length && !stopped.length;
  const openCount = code.length + scheduled.length;
  const summary = [
    running.length && `${running.length} running`,
    needsYou.length && `${needsYou.length} need${needsYou.length === 1 ? "s" : ""} you`,
  ].filter(Boolean).join(" · ") || (stopped.length ? `${stopped.length} stopped` : loading ? "Checking activity…"
    : incomplete || !snapshot ? "Some activity is unavailable" : older || rowOffset ? "Older chats" : "All quiet");
  const select = (next: Tab) => { setTab(next); setPage(newest); };
  const refresh = () => {
    void Promise.allSettled([query.refetch(), helpers?.refresh(), live?.refetch()]);
  };
  const relevant: OpenWorkGroup[] = tab === "Now" ? ["stopped", "needsYou"] : ["code", "scheduled"];
  const more = relevant.some(key => snapshot?.truncated[key]);
  const empty = tab === "Now" ? quiet : !openCount;
  const canCheckOlder = snapshot && (snapshot.nextEventsCursor !== null || snapshot.nextThreadOffset !== null);
  return <div data-open-work="">
    <header className="flex items-center justify-between gap-2">
      <div className="min-w-0">
        <h1 className="m-0 text-[15px] font-semibold tracking-tight">Activity</h1>
        <p className="m-0 mt-0.5 truncate text-xs tabular-nums text-muted-foreground" aria-live="polite">{summary}</p>
      </div>
      <button type="button" className={`${quietClass} shrink-0 bg-foreground/5`} disabled={query.isFetching} onClick={refresh}>Refresh</button>
    </header>
    <div role="tablist" aria-label="Activity" className="my-5 flex rounded-full border border-border/50 bg-card/80 p-1">
      {tabs.map((name, index) => <button type="button" key={name} role="tab" id={`activity-${index}`} aria-selected={tab === name}
        tabIndex={tab === name ? 0 : -1} aria-controls="activity-panel" onClick={() => select(name)}
        onKeyDown={event => {
          const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : null;
          if (next === null) return;
          event.preventDefault();
          select(tabs[next]);
          document.getElementById(`activity-${next}`)?.focus();
        }}
        className="flex min-h-11 min-w-0 flex-1 items-center justify-center gap-1 rounded-full text-xs font-medium text-muted-foreground hover:text-foreground aria-selected:bg-foreground/10 aria-selected:text-foreground">
        {name}
        {name === "Open work" && openCount > 0 && <span className="rounded-full bg-foreground/5 px-1.5 text-[11px] tabular-nums" data-open-work-total="">
          {openCount}{partial || snapshot?.truncated.code || snapshot?.truncated.scheduled ? "+" : ""}
        </span>}
      </button>)}
    </div>
    <div key={`${tab}-${rowOffset}-${threadOffset}-${eventsCursor}`} role="tabpanel" id="activity-panel" aria-labelledby={`activity-${tabs.indexOf(tab)}`} className="space-y-5 text-xs">
      {helpers?.notice}
      {tab === "History" ? <>
        {history}
        <ActivityGroup group="earlier" title="Earlier helpers" items={earlier} />
        {helpers?.links}
        {helpers?.alerts}
      </> : <>
        {query.isLoading ? <p data-open-work-state="loading">Checking open work…</p>
          : query.error ? <div data-open-work-state="error">Couldn’t check open work.
            <button type="button" className={quietClass} onClick={refresh}>Try again</button></div>
          : partial ? <p data-open-work-state="unavailable">Couldn’t check all activity.</p> : null}
        {live?.failed && <p>Couldn’t check running bots.</p>}
        {snapshot && !loading && !incomplete && empty && <div data-open-work-state="empty" className="py-6 text-center text-[13px] text-muted-foreground">
          <p className="m-0">{older || rowOffset ? "Nothing else on this page." : tab === "Now" ? "All quiet right now." : "Nothing open right now."}</p>
          {tab === "Now" && (openCount > 0 || hasHistory || earlier.length > 0 || helpers?.links) &&
            <button type="button" className={quietClass} onClick={() => select(openCount ? "Open work" : "History")}>{openCount ? "View open work" : "View history"}</button>}
        </div>}
        {tab === "Now" ? <>
          <ActivityGroup group="needsYou" title="Needs you" items={needsYou} />
          <ActivityGroup group="running" title="Running" items={running} />
          <ActivityGroup group="stopped" title="Stopped" items={stopped} />
        </> : <>
          <ActivityGroup group="code" title="Next steps" items={code} />
          <ActivityGroup group="scheduled" title="Scheduled" items={scheduled} />
          {snapshot && snapshot.sources.automations.status !== "ok" && <p data-open-work-partial="" className="text-muted-foreground">Some scheduled automations may be missing.</p>}
        </>}
        {(more || rowOffset > 0 || older || canCheckOlder) && <div className="flex flex-wrap gap-1" data-open-work-show-more="">
          {(rowOffset > 0 || older) && <button type="button" className={quietClass} onClick={() => setPage(newest)}>Newest chats</button>}
          {rowOffset > 0 && <button type="button" className={quietClass} onClick={() => setPage({ ...page, rowOffset: Math.max(0, rowOffset - limit) })}>Previous page</button>}
          {more && snapshot?.nextRowOffset != null && <button type="button" className={quietClass} onClick={() => setPage({ ...page, rowOffset: snapshot.nextRowOffset! })}>Next page</button>}
          {canCheckOlder && <button type="button" data-open-work-more-events="" className={quietClass} onClick={() =>
            setPage({ rowOffset: 0, eventsCursor: snapshot.nextEventsCursor ?? 0,
              threadOffset: snapshot.nextEventsCursor !== null ? threadOffset : snapshot.nextThreadOffset! })}>Check older chats</button>}
        </div>}
      </>}
    </div>
  </div>;
}
