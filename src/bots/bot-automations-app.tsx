import { experimental_useRpcMutation as useRpcMutation, experimental_useRpcQuery as useRpcQuery, useSdk } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useState, type ReactNode } from "react";
import { useMotionLevel } from "../appearance/motion";
import { SwitchTrack, usePageVisible } from "../interface/ui-shared";
import { labelFor } from "../routing/model-labels";
import { AUTOMATION_BRIEFING, timeWords, hasScheduleWords, scheduleWords, statusWords, upcomingWords } from "./automation-words";
import { botAutomationsContract as contract, type BotAutomation } from "./bot-automations-contract";

const button = "min-h-11 rounded-full px-3.5 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:min-h-8";
const quiet = `${button} ring-1 ring-border hover:bg-accent`;
const CHECK_MS = 5000;

/** Whether BB may have changed it since it was read: it is running, or its time has come. */
function moving({ lastStatus, finished, on, trigger, nextRunAt }: BotAutomation, now: number) {
  const due = on ? nextRunAt : trigger.triggerType === "once" && !finished ? trigger.runAt : null;
  return lastStatus === "running" || (due !== null && due <= now);
}

interface Props {
  role: string;
  displayName: string;
  icon: ReactNode;
  /** The bot's open chats, best default first. A request goes to one of them, and that is where it will run. */
  chats: readonly { threadId: string; title: string }[];
  openChat(threadId: string): void;
  startChat(): void;
}

/** Bot settings → Automations: what this bot does by itself, and a box to ask it for more. */
export function BotAutomations({ icon, ...props }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details data-bot-automations="" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{icon}Automations</summary>
      {open && <AutomationList {...props} />}
    </details>
  );
}

function AutomationList({ role, displayName, chats, openChat, startChat }: Omit<Props, "icon">) {
  const query = useRpcQuery({ contract, method: "listBotAutomations", input: { role } });
  const { refetch, data } = query;
  const visible = usePageVisible();
  const items = data?.items;
  // BB runs automations on its own, so nothing tells this page when one starts or ends.
  useEffect(() => {
    if (!items || !visible) return;
    const timer = setInterval(() => { if (items.some((item) => moving(item, Date.now()))) void refetch(); }, CHECK_MS);
    return () => clearInterval(timer);
  }, [items, visible, refetch]);

  if (!data) {
    return <div className="px-2 py-3 text-[13px] text-muted-foreground">
      {query.error ? <p role="alert" className="m-0 text-destructive">Couldn’t load automations. <button type="button" className={quiet} onClick={() => void refetch()}>Try again</button></p> : "Loading…"}
    </div>;
  }
  if (!data.available) {
    return <p className="m-0 px-2 py-3 text-[13px] text-muted-foreground">Automations are turned off. Turn them on in BB’s Plugins settings.</p>;
  }
  const row = (item: BotAutomation) => <AutomationRow key={item.id} role={role} item={item} chats={chats} openChat={openChat} changed={refetch} />;
  const current = data.items.filter((item) => !item.finished);
  const finished = data.items.filter((item) => item.finished);
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 px-2 py-3">
      {current.length > 0
        ? <ul className="m-0 grid list-none grid-cols-1 gap-1.5 p-0">{current.map(row)}</ul>
        : <p className="m-0 text-[13px] text-muted-foreground">{displayName} does nothing on a schedule yet.</p>}
      <AskForOne displayName={displayName} chats={chats} usual={current.find((item) => item.runsIn?.open)?.runsIn?.threadId} openChat={openChat} startChat={startChat} />
      {finished.length > 0 && <details data-finished-automations="">
        <summary className="flex min-h-11 cursor-pointer items-center rounded-[12px] px-1 text-[13px] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8">Finished ({finished.length})</summary>
        <ul className="m-0 mt-1.5 grid grid-cols-1 max-h-[40vh] list-none gap-1.5 overflow-y-auto p-0">{finished.map(row)}</ul>
      </details>}
    </div>
  );
}

const resultWords = { running: "Running", skipped: "Skipped", succeeded: "Succeeded", failed: "Failed" };
function lastRun(item: Pick<BotAutomation, "lastRunAt" | "lastStatus">) {
  return item.lastRunAt && item.lastStatus ? resultWords[item.lastStatus] + " · " + timeWords(item.lastRunAt, Date.now()) : "No runs yet";
}

function AutomationRow({ role, item, chats, openChat, changed }: { chats: Props["chats"]; role: string; item: BotAutomation; openChat(threadId: string): void; changed(): Promise<unknown> }) {
  const move = useRpcMutation({ contract, method: "moveBotAutomation" });
  const [target, setTarget] = useState("");
  const runnerId = item.runsIn?.threadId;
  const alternatives = chats.filter(chat => chat.threadId !== runnerId);
  const { execution, report, review } = item;
  const switchOn = useRpcMutation({ contract, method: "setBotAutomationOn" });
  const run = useRpcMutation({ contract, method: "runBotAutomation" });
  const remove = useRpcMutation({ contract, method: "deleteBotAutomation" });
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const animate = useMotionLevel() === "full";
  const closed = item.runsIn?.open === false;
  const status = closed ? { text: "Chat closed", failed: false } : statusWords(item, Date.now());
  const priorRunner = runnerId && item.lastThreadId && item.lastThreadId !== runnerId;
  const provider = execution && labelFor(execution.providerId, null).replace(/^acp-/, "").replaceAll("-", " ").replace(/^./, c => c.toUpperCase());
  const isRunning = item.lastStatus === "running";

  async function act(work: () => Promise<unknown>, problem: string) {
    setBusy(true);
    setFailed(null);
    try {
      await work();
      await changed();
    } catch {
      setFailed(problem);
    }
    setBusy(false);
  }

  return (
    <li className="relative min-w-0 rounded-[14px] ring-[0.5px] ring-foreground/10" data-automation={item.id}>
      <details className="min-w-0">
        <summary className={`cursor-pointer list-none rounded-[14px] py-2 pl-3 ${item.finished ? "pr-3" : "pr-[68px]"} outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden`}>
          <span className="line-clamp-2 break-words text-[13px] leading-5 font-medium">{item.name} <span aria-hidden="true" className="text-muted-foreground">›</span></span>
          <span className="block text-[13px] leading-5 text-muted-foreground">
            {scheduleWords(item.trigger)} · <span className={status.failed ? "text-destructive" : undefined}>{status.text}</span>
          </span>
          {execution && !closed && <span className="block break-words text-[13px] text-muted-foreground">
            {[provider, execution.model && labelFor(execution.providerId, execution.model), execution.reasoningLevel].filter(Boolean).join(" · ")}
          </span>}
          {item.trigger.triggerType === "schedule" && <span className="block text-[13px] text-muted-foreground">{priorRunner && "Previous chat · "}{lastRun(item)}{status.failed && item.on && item.nextRunAt ? " · Next " + timeWords(item.nextRunAt, Date.now()) : ""}</span>}
        </summary>
        <div className="grid grid-cols-1 gap-2 px-3 pb-3 text-[13px] leading-5 text-muted-foreground">
          <p className="m-0" data-automation-runs-in="">
            {item.runsIn ? <>Runs in {item.runsIn.open
              ? <button type="button" className="min-h-11 break-words text-left font-medium text-foreground underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => openChat(item.runsIn!.threadId)}>{item.runsIn.title ?? "this chat"}</button>
              : <>{item.runsIn.title ? `“${item.runsIn.title}”` : "a chat"}, which is closed, so it won’t run.</>}</>
              : item.prompt === null ? "Runs in the background, without a chat." : "Starts a new chat each time."}
          </p>
          {item.runsIn?.open && <p className="m-0">Use the model picker in that chat to change the model, reasoning or provider.</p>}
          {runnerId && alternatives.length > 0 && <details key={runnerId}>
            <summary className="flex min-h-11 cursor-pointer items-center text-[13px] font-medium text-foreground">{closed ? "Choose an open chat" : "Move to another chat"}</summary>
            <select aria-label="New runner" className="min-h-11 w-full truncate rounded-[12px] bg-transparent px-3 text-base ring-1 ring-border sm:text-[13px]"
              value={target} onChange={event => setTarget(event.target.value)}>
              <option value="">Choose a chat</option>
              {alternatives.map(chat => <option key={chat.threadId} value={chat.threadId}>{chat.title}</option>)}
            </select>
            <p>Uses that chat’s model and keeps the same schedule and approvals. Check the instructions for files tied to the old chat.</p>
            <button type="button" className={quiet} disabled={busy || isRunning || !alternatives.some(chat => chat.threadId === target)}
              onClick={() => void act(() => move.mutate({ role, id: item.id, from: runnerId, to: target }),
                "Check the runner. Use an idle chat in the same workspace and remove chat-specific file paths first.")}>Move schedule</button>
          </details>}
          {closed && alternatives.length === 0 && <p className="m-0">Start a new chat first, then come back to move this schedule.</p>}
          {item.recent?.length ? <details>
            <summary className="min-h-11 cursor-pointer py-3 text-[13px]">Recent runs</summary>
            {item.recent.map((run, index) => (
              <p key={index}>
                {resultWords[run.status]} · {timeWords(run.startedAt, Date.now())}
              </p>
            ))}
          </details> : null}
          {!hasScheduleWords(item.trigger) && item.upcoming.length > 0 && <p className="m-0" data-automation-upcoming="">{upcomingWords(item, Date.now())}</p>}
          {item.prompt !== null && <p className="m-0 max-h-[40vh] overflow-y-auto whitespace-pre-wrap break-words" data-automation-prompt="">{item.prompt}</p>}
          {status.failed && item.lastError && <p className="m-0 break-words text-destructive">{item.lastError}</p>}
          {confirming ? <div role="group" aria-label={`Delete ${item.name}`} className="flex flex-wrap items-center gap-2">
            <span className="text-foreground">Delete this automation? The chat stays.</span>
            <button type="button" className={quiet} disabled={busy} onClick={() => setConfirming(false)}>Keep</button>
            <button type="button" className={`${button} bg-destructive text-destructive-foreground`} disabled={busy}
              onClick={() => void act(() => remove.mutate({ role, id: item.id }), "Couldn’t delete it. Try again.")}>Delete</button>
          </div> : <div className="flex flex-wrap gap-2">
            <button type="button" className={quiet} disabled={busy || isRunning || closed}
              onClick={() => void act(() => run.mutate({ role, id: item.id }), "Couldn’t start it. Try again.")}>{isRunning ? "Running…" : "Run now"}</button>
            {!item.runsIn && item.lastThreadId && <button type="button" className={quiet} onClick={() => openChat(item.lastThreadId!)}>Open last run</button>}
            <button type="button" className={`${button} text-destructive hover:bg-destructive/10`} disabled={busy} onClick={() => setConfirming(true)}>Delete</button>
          </div>}
        </div>
      </details>
      {review && <div className="break-words px-3 pb-3 text-[13px]">
        Independent review by {review.owner} · {review.name}
        <div className="text-muted-foreground">{scheduleWords(review.trigger)} · {review.on ? lastRun(review) : "Paused"}
          {review.on && review.nextRunAt && <> · Next {timeWords(review.nextRunAt, Date.now())}</>}
        </div>
      </div>}
      {report && <div className="grid gap-1 break-words px-3 pb-3 text-[13px]">
        <span className="text-muted-foreground">Report · {new Date(report.asOf).toLocaleString()}</span>
        {report.outcome && <span>{report.outcome}</span>}
        {report.scores?.map(({ label, value, outOf }, i) => <div key={i} className="flex justify-between gap-2">
          <span>{label}</span><span className="shrink-0 tabular-nums">{value} / {outOf}</span>
        </div>)}
        {report.improving && <span>Improving · {report.improving}</span>}
      </div>}
      {!item.finished && <button type="button" role="switch" aria-checked={item.on} aria-label={item.name} title={item.on ? "Pause" : "Resume"} disabled={busy || (closed && !item.on)}
        onClick={() => void act(() => switchOn.mutate({ role, id: item.id, on: !item.on }), item.on ? "Couldn’t turn it off. Try again." : "Couldn’t turn it on. Try again.")}
        className="absolute top-1.5 right-3 inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-end rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50">
        <SwitchTrack on={item.on} animate={animate} />
      </button>}
      {failed && <p role="alert" className="m-0 px-3 pb-2.5 text-xs text-destructive">{failed}</p>}
    </li>
  );
}

/** Asking is how you add or change one. It goes out as the user's own message, and the bot does the rest. */
function AskForOne({ displayName, chats, usual, openChat, startChat }: Pick<Props, "displayName" | "chats" | "openChat" | "startChat"> & {
  /** Where this bot's automations already run, so a new one joins them unless the user picks another chat. */
  usual: string | undefined;
}) {
  const sdk = useSdk();
  const id = useId();
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string>();
  const chat = chats.find((entry) => entry.threadId === picked) ?? chats.find((entry) => entry.threadId === usual) ?? chats[0];
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);

  if (!chat) {
    return <div className="grid justify-items-start gap-2">
      <p className="m-0 text-[13px] text-muted-foreground">Start a chat and tell {displayName} what to do and when. It will run in that chat.</p>
      <button type="button" className={`${button} bg-foreground text-background hover:opacity-90`} onClick={startChat}>Start a chat</button>
    </div>;
  }
  async function send(threadId: string) {
    setSending(true);
    setFailed(false);
    try {
      await sdk.threads.send({
        threadId,
        mode: "steer-if-supported",
        input: [
          { type: "text", text: text.trim(), mentions: [] },
          // Chats started before this shipped don't have it in their briefing.
          { type: "text", text: AUTOMATION_BRIEFING, mentions: [], visibility: "agent-only" },
        ],
      });
      openChat(threadId);
    } catch {
      setFailed(true);
      setSending(false);
    }
  }
  return (
    <form className="grid grid-cols-1 gap-2" onSubmit={(event) => { event.preventDefault(); if (text.trim() && !sending) void send(chat.threadId); }}>
      <label htmlFor={id} className="text-[13px] font-medium">Ask {displayName} to add or change one</label>
      <textarea id={id} rows={2} value={text} maxLength={4000} disabled={sending}
        onChange={(event) => {
          setText(event.target.value);
          // The list behind this refreshes on its own. A request stays with the chat it was started for.
          setPicked(chat.threadId);
        }}
        placeholder="Every weekday at 9, check what’s stuck and tell me"
        className="min-h-11 w-full resize-y rounded-[12px] bg-transparent px-3 py-2.5 text-base leading-[22px] ring-1 ring-border outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring sm:text-sm" />
      <div className="flex flex-wrap items-center justify-between gap-2">
        {chats.length > 1
          ? <label className="flex min-w-0 flex-1 basis-56 items-center gap-2 text-xs text-muted-foreground"><span className="shrink-0">Runs in</span>
            <select value={chat.threadId} disabled={sending} onChange={(event) => setPicked(event.target.value)}
              className="min-h-11 min-w-0 flex-1 truncate rounded-full bg-transparent px-3 text-base text-foreground ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8 sm:text-[13px]">
              {chats.map(({ threadId, title }) => <option key={threadId} value={threadId}>{title}</option>)}
            </select>
          </label>
          : <p className="m-0 min-w-0 flex-1 basis-48 break-words text-xs text-muted-foreground">Runs in “{chat.title}”.</p>}
        <button type="submit" disabled={!text.trim() || sending} className={`${button} shrink-0 bg-foreground text-background hover:opacity-90`}>{sending ? "Sending…" : `Ask ${displayName}`}</button>
      </div>
      {failed && <p role="alert" className="m-0 text-xs text-destructive">Your message wasn’t sent. Try again.</p>}
    </form>
  );
}
