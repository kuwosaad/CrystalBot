import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { isSystemNotice, liveManualAsk, waitingForAnswer } from "./live-asks";
import { experimental_useRpcMutation as useRpcMutation, experimental_useRpcQuery as useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { manualDecisionsContract, type ManualDecision } from "./manual-decisions-contract";
import { useAsyncAction } from "../interface/ui-shared";

const button = "inline-flex min-h-11 max-w-full items-center justify-center rounded-[10px] px-3 text-sm outline-none ring-1 ring-border hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:min-h-9";
const primary = "inline-flex min-h-11 max-w-full items-center justify-center rounded-[10px] bg-foreground px-3 text-sm text-background outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 sm:min-h-9";
const longText = "whitespace-pre-wrap break-words wrap-anywhere";
const optionRow = "flex min-h-11 w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-[10px] px-2 py-2.5 text-sm ring-1 ring-border has-[:checked]:bg-accent sm:min-h-9";
const textareaClass = "mt-1 w-full max-w-full min-w-0 resize-y rounded-[10px] bg-transparent px-3 py-2 text-sm ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring";
type SendCheck = "idle" | "checking" | "settled" | "check_failed";
type SendNotice = null | "unsent" | "in_doubt" | "still_sending";

// A saved question may predate suggested answers. Never guess consent or
// invent choices for provider-owned approvals.
const clarificationPrompts = [
  "What do you recommend and why?",
  "Show me the options first.",
];
const replyPrompts = [...clarificationPrompts, "Please hold off for now."];

export function useLiveManualAsks(threads: readonly PluginSidebarThread[], surface: "chat" | "sidebar") {
  const saved = useRpcQuery({ contract: manualDecisionsContract, method: "listManualDecisions", input: {} });
  const visible = surface === "chat" ? liveManualAsk : waitingForAnswer;
  return useMemo(() => {
    const byId = new Map(threads.map((thread) => [thread.id, thread]));
    return saved.data?.decisions?.filter((row) => {
      const thread = byId.get(row.threadId);
      return thread && !thread.isArchived && visible(thread.status, thread.runtimeStatus, thread.experimental_statusChangedAt, row);
    }) ?? [];
  }, [threads, saved.data, visible]);
}

// Annotate display rows only. Native interaction lookups still use the SDK snapshot.
export function useQuestionStatus(local: readonly PluginSidebarThread[]) {
  const threads = local;
  const asks = useLiveManualAsks(threads, "sidebar");
  return useMemo(() => {
    if (!asks.length) return threads;
    const waiting = new Set(asks.map(ask => ask.threadId));
    return threads.map(thread => waiting.has(thread.id) ? { ...thread, hasSavedQuestion: true } : thread);
  }, [threads, asks]);
}

export function ManualAskCard({ decision: initial, onFailure }: { decision: ManualDecision; onFailure: (message: string | null) => void }) {
  const [resolved, setResolved] = useState(false);
  const mutation = useRpcMutation({ contract: manualDecisionsContract, method: "answerManualDecision" });
  const markHandled = useRpcMutation({ contract: manualDecisionsContract, method: "markManualDecisionHandled" });
  const saved = useRpcQuery({ contract: manualDecisionsContract, method: "listManualDecisions", input: {} });
  const [choice, setChoice] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [note, setNote] = useState("");
  const answer = [choice, note.trim()].filter(Boolean).join("\n");
  const [check, setCheck] = useState<SendCheck>("idle");
  const [notice, setNotice] = useState<SendNotice>(null);
  const { busy, error, setError, run } = useAsyncAction<string | null>(null);
  const decision = saved.data?.decisions.find((row) => row.id === initial.id) ?? initial;

  const systemNotice = isSystemNotice(decision.key);
  const requestChoices = !decision.choices && clarificationPrompts.includes(choice);

  async function checkSent() {
    setNotice(null);
    setCheck("checking");
    await saved.refetch();
    setCheck("settled");
  }
  // A refetch that fails keeps the old list, so only a settled read with no error counts.
  useEffect(() => {
    if (check !== "settled" || saved.isFetching) return;
    if (saved.error || !saved.data) { setCheck("check_failed"); return; }
    setCheck("idle");
    const row = saved.data.decisions.find((entry) => entry.id === initial.id);
    if (!row) setResolved(true);
    else {
      onFailure(null);
      setNotice(row.state === "open" ? "unsent" : "in_doubt");
    }
  }, [check, saved.isFetching, saved.error, saved.data]);

  function send(event: FormEvent) {
    event.preventDefault();
    const value = answer.trim();
    if (!value || value.length > 2000 || locked) return;
    setNotice(null);
    onFailure(null);
    void run(async () => {
      let result;
      try {
        result = await mutation.mutate({ id: decision.id, answer: value, ...(requestChoices && { requestChoices }) });
      } catch {
        // The turn may have already ended and unmounted this card.
        onFailure("Couldn’t confirm your answer was sent. Check this chat before sending again.");
        void checkSent();
        return;
      }
      if (result.status === "delivery_failed") onFailure("Couldn’t send the answer.");
      else if (result.status === "in_progress") void checkSent();
      else {
        if (result.status === "expired" || result.status === "not_found") onFailure("This question expired. Your answer wasn't sent.");
        setResolved(true);
      }
    });
  }
  function markDone() {
    setError(null);
    setNotice(null);
    void markHandled.mutate({ id: decision.id }).then(({ closed }) => {
      if (closed) setResolved(true);
      else {
        setNotice("still_sending");
        void saved.refetch();
      }
    }).catch(() => setError("Couldn’t mark this handled. Try again."));
  }
  const locked = check !== "idle" || decision.state !== "open";
  const disabled = busy || mutation.isPending || markHandled.isPending || locked;
  const uncertain = decision.state === "uncertain" || (decision.state === "sending" && notice === "in_doubt") || notice === "still_sending";
  if (resolved) return null;
  return <div data-manual-decision={decision.id} className="rounded-2xl bg-card p-4 ring-1 ring-border">
    <p className={longText}>{decision.question}</p>
    <form onSubmit={send} className="mt-4 grid w-full min-w-0 gap-2">
      <fieldset disabled={disabled} className="m-0 grid w-full min-w-0 gap-2 border-0 p-0">
        <legend className="sr-only">Your answer</legend>
        {(decision.choices ?? replyPrompts).map((option) => <label key={option} className={optionRow}>
          <input className="mt-0.5 shrink-0" type="radio" name={decision.id} checked={choice === option} onChange={() => setChoice(option)} />
          <span className={`min-w-0 flex-1 ${longText}`}>{option}</span>
        </label>)}
        {!systemNotice && choice && <button type="button" className="min-h-11 justify-self-start px-2 text-sm underline sm:min-h-9" onClick={() => setChoice("")}>Clear choice</button>}
        {!systemNotice && <button type="button" aria-expanded={expanded}
          className="min-h-11 justify-self-start px-2 text-sm underline sm:min-h-9" onClick={() => setExpanded(!expanded)}>
          {expanded ? "Hide note" : note ? "Edit note" : choice ? "Add a note" : "Write your own answer"}
        </button>}
        {!systemNotice && expanded && <textarea aria-label="Your answer" rows={2} className={textareaClass} value={note}
          placeholder={choice ? "Add a note (optional)" : "Or write your own answer"} onChange={(event) => setNote(event.target.value)} />}
        {answer.length > 2000 && <p role="alert" className="text-sm text-destructive">Shorten your answer by {answer.length - 2000} characters.</p>}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary} disabled={!answer.trim() || answer.length > 2000 || disabled}>{busy ? "Sending…" : requestChoices ? "Ask bot" : "Send answer"}</button>
        {systemNotice && decision.state === "open" &&
          <button type="button" className={button} disabled={disabled} onClick={markDone}>Dismiss</button>}
      </div>
    </form>
    {check === "checking" || check === "settled" ? <p className="mt-2 text-sm text-muted-foreground" role="status">Checking whether your answer was sent…</p> : null}
    {check === "check_failed" && <div className="mt-2 grid gap-2">
      <p role="alert" className="text-sm text-destructive">Couldn’t check whether your answer was sent.</p>
      <div><button type="button" className={button} onClick={() => void checkSent()}>Check status</button></div>
    </div>}
    {notice === "unsent" && decision.state === "open" && <p className="mt-2 text-sm text-muted-foreground" role="status">Your answer wasn’t sent. You can send it again.</p>}
    {notice === "still_sending" && <p className="mt-2 text-sm text-muted-foreground" role="status">Still sending. Check again in a moment.</p>}
    {decision.state === "sending" && !uncertain && check === "idle" && <p className="mt-2 text-sm text-muted-foreground" role="status">Sending your answer…</p>}
    {uncertain && <div className="mt-2 grid gap-2">
      <p className="text-sm text-muted-foreground">Check this chat first. Your answer may already be queued. Mark handled closes this without sending.</p>
      <div><button type="button" className={button} disabled={markHandled.isPending} onClick={markDone}>Mark handled</button></div>
    </div>}
    {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
  </div>;
}
