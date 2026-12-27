import { ManualAskCard, useLiveManualAsks } from "../decisions/manual-ask-card";
import { waitingForInput } from "../decisions/live-asks";
import { useBotProfiles } from "../bots/bot-profile-app";
import {
  experimental_Icon as Icon,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useComposer,
  useSdk,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useState, type FormEvent } from "react";
import { StaticAskerAvatar } from "../appearance/avatar-motion";
import { useCardEnterMotion } from "../appearance/motion";
import { conversationDescendants } from "../team/parent-board-app";
import { useRoleContinuationsQuery } from "./chat-view-app";
import { toInboxItems, type InboxItem } from "../team/parent-board";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { useLineage, useRoles } from "../interface/simple-mode-app";
import { teamContract, type RoleRecord } from "../team/team";
import { roleOf } from "../team/team-lineage";
import { createExternalStore, resolveTeamPlacements, useInteractionResolver } from "../interface/ui-shared";

type Interactions = ReturnType<typeof useSdk>["threads"]["interactions"];
type Interaction = Awaited<ReturnType<Interactions["list"]>>[number];
type Resolution = Parameters<Interactions["resolve"]>[0]["resolution"];
type Question = Extract<Interaction["payload"], { kind: "user_question" }>["questions"][number];
type Answer = { selected: string[]; freeText?: string };
type Approval = Extract<Interaction["payload"], { kind: "approval" }>;

type Request = { interaction: Interaction; item: InboxItem };
type Receipt = { threadId: string; interactionId: string; title: string; status: string; visible: boolean };
type ReportFailure = (id: string, message: string | null) => void;
type AskTarget = {
  reportFailure: ReportFailure;
  thread: PluginSidebarThread;
  name: string;
  appearance: RoleRecord | undefined;
  inOwnChat: boolean;
};

const RECEIPT_TTL_MS = 4000;
const receiptStore = createExternalStore<readonly Receipt[]>([]);
const receiptTimers = new Map<string, ReturnType<typeof setTimeout>>();

function receiptKey(threadId: string, interactionId: string) {
  return `${threadId}:${interactionId}`;
}

function hideReceipt(threadId: string, interactionId: string) {
  const key = receiptKey(threadId, interactionId);
  const timer = receiptTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    receiptTimers.delete(key);
  }
  const current = receiptStore.get();
  if (!current.some((entry) => entry.threadId === threadId && entry.interactionId === interactionId && entry.visible)) return;
  receiptStore.set(current.map((entry) =>
    entry.threadId === threadId && entry.interactionId === interactionId ? { ...entry, visible: false } : entry,
  ));
}

function saveReceipt(receipt: Omit<Receipt, "visible">) {
  const key = receiptKey(receipt.threadId, receipt.interactionId);
  const previous = receiptTimers.get(key);
  if (previous) clearTimeout(previous);
  receiptStore.update((current) => {
    const filtered = current.filter((entry) => entry.threadId !== receipt.threadId || entry.interactionId !== receipt.interactionId);
    const evicted = filtered.length > 79 ? filtered.slice(0, filtered.length - 79) : [];
    for (const old of evicted) {
      const oldKey = receiptKey(old.threadId, old.interactionId);
      const oldTimer = receiptTimers.get(oldKey);
      if (oldTimer) {
        clearTimeout(oldTimer);
        receiptTimers.delete(oldKey);
      }
    }
    return [...filtered.slice(-79), { ...receipt, visible: true }];
  });
  receiptTimers.set(key, setTimeout(() => hideReceipt(receipt.threadId, receipt.interactionId), RECEIPT_TTL_MS));
}

function useRequests(thread: PluginSidebarThread) {
  const sdk = useSdk();
  const { id, hasPendingInteraction, updatedAt } = thread;
  const [requests, setRequests] = useState<Request[]>([]);
  useEffect(() => {
    if (!hasPendingInteraction) {
      setRequests([]);
      return;
    }
    const controller = new AbortController();
    void sdk.threads.interactions.list({ threadId: id, signal: controller.signal }).then((interactions) => {
      if (controller.signal.aborted) return;
      const inbox = new Map(toInboxItems(interactions).map((item) => [item.id, item]));
      setRequests(interactions.flatMap((interaction) => {
        const item = inbox.get(interaction.id);
        return item && item.kind !== "other" ? [{ interaction, item }] : [];
      }));
    }).catch(() => {
      if (!controller.signal.aborted) setRequests([]);
    });
    return () => controller.abort();
  }, [sdk, id, hasPendingInteraction, updatedAt]);
  return requests;
}

const button = "rounded-full px-3 py-1.5 text-[13px] font-medium outline-none ring-1 ring-foreground/10 hover:bg-foreground/[0.08] focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
const choice = "flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm leading-5 outline-none ring-[0.5px] ring-foreground/10 hover:bg-foreground/[0.05] focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";

function QuestionChoices({ question, answer, disabled, keepNote, onChange }: {
  keepNote: boolean;
  question: Question;
  answer: Answer;
  disabled: boolean;
  onChange: (answer: Answer) => void;
}) {
  const [focusIndex, setFocusIndex] = useState(0);
  if (!question.options?.length) return null;
  const multi = question.multiSelect;
  return (
    <div
      className="grid gap-1.5"
      role={multi ? "group" : "radiogroup"}
      aria-label={question.prompt}
      onKeyDown={(event) => {
        if (multi || disabled) return;
        const options = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]');
        const current = Array.from(options).findIndex((option) => option === event.target);
        if (current < 0) return;
        const direction = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
        if (!direction) return;
        event.preventDefault();
        options[(current + direction + options.length) % options.length]?.focus();
      }}
    >
      {question.options.map((option, index) => {
        const checked = answer.selected.includes(option.value);
        return (
          <button
            key={option.value}
            type="button"
            role={multi ? "checkbox" : "radio"}
            aria-checked={checked}
            tabIndex={!multi && focusIndex !== index ? -1 : undefined}
            onFocus={() => setFocusIndex(index)}
            disabled={disabled}
            className={`${choice} ${checked ? "bg-foreground/[0.08] ring-foreground/25" : ""}`}
            onClick={() => onChange({
              selected: multi
                ? checked ? answer.selected.filter((value) => value !== option.value) : [...answer.selected, option.value]
                : [option.value],
              freeText: multi || keepNote ? answer.freeText : undefined,
            })}
          >
            <span className="min-w-0 flex-1">
              <span className="block">{option.label}</span>{" "}
              {option.description && <span className="block text-xs text-muted-foreground">{option.description}</span>}
            </span>
            {checked && <Icon name="Check" className="size-4 shrink-0" />}
          </button>
        );
      })}
    </div>
  );
}

export function QuestionForm({ questions, busy, submit, confirm = false }: {
  confirm?: boolean;
  questions: Question[];
  busy: boolean;
  submit: (answers: Record<string, Answer>) => void;
}) {
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const first = questions[0];
  if (!first) return null;

  const oneTap = !confirm && questions.length === 1 && !first.multiSelect;
  const answerFor = (id: string): Answer => answers[id] ?? { selected: [] };
  const setAnswer = (id: string, next: Answer) => setAnswers((current) => ({ ...current, [id]: next }));
  const ready = questions.every((question) => !question.required || answerFor(question.id).selected.length || answerFor(question.id).freeText?.trim());

  function send(event: FormEvent) {
    event.preventDefault();
    if (busy || !ready) return;
    submit(Object.fromEntries(questions.flatMap((question) => {
      const { selected, freeText } = answerFor(question.id);
      const text = freeText?.trim();
      return !selected.length && !text && !question.required ? [] : [[question.id, {
        selected: oneTap && text ? [] : selected,
        ...(text ? { freeText: text } : {}),
      }]];
    })));
  }

  return (
    <form className="mt-3 grid gap-3" onSubmit={send}>
      {questions.map((question, index) => {
        const answer = answerFor(question.id);
        return (
          <div key={question.id} className="grid gap-1.5">
            {(confirm || questions.length > 1) && <p className="text-sm leading-5">{question.prompt}</p>}
            <QuestionChoices
              question={question}
              answer={answer}
              keepNote={questions.length > 1}
              disabled={busy}
              onChange={(next) => {
                setAnswer(question.id, next);
                if (oneTap) submit({ [question.id]: next });
              }}
            />
            {question.allowFreeText && (
              <div className="flex min-h-9 items-center gap-1 rounded-2xl px-2 ring-[0.5px] ring-foreground/10 focus-within:ring-foreground/25">
                <textarea
                  rows={3}
                  aria-label={questions.length === 1 ? "Your answer" : confirm ? `Your answer to question ${index + 1}` : `Answer: ${question.prompt}`}
                  className="min-w-0 flex-1 bg-transparent px-1.5 text-sm leading-5 outline-none"
                  placeholder={question.options?.length ? "Write your own answer" : "Write an answer"}
                  value={answer.freeText ?? ""}
                  disabled={busy}
                  onChange={(event) =>
                    setAnswer(question.id, { selected: (oneTap || (confirm && questions.length === 1 && !question.multiSelect)) ? [] : answer.selected, freeText: event.target.value })
                  }
                />
                {oneTap && (
                  <button
                    type="submit"
                    aria-label="Send answer"
                    disabled={busy || !answer.freeText?.trim()}
                    className="flex size-7 items-center justify-center rounded-full bg-foreground text-background outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30"
                  >
                    <Icon name="ArrowUp" className="size-4" />
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
      {!oneTap && (
        <div><button type="submit" className={button} disabled={busy || !ready}>{confirm ? "Send answer" : "Send answers"}</button></div>
      )}
      {oneTap && !first.required && !answerFor(first.id).freeText?.trim() && (
        <div><button type="button" className={button} disabled={busy} onClick={() => submit({})}>Skip</button></div>
      )}
    </form>
  );
}

function approvalDetail({ subject }: Approval) {
  if (subject.kind === "command") return subject.cwd ? `${subject.cwd}\n${subject.command}` : subject.command;
  if (subject.kind === "plan") return subject.plan;
  if (subject.kind === "file_change") return subject.writeScope;
  if (subject.kind === "tool_use") return subject.presentation?.detail;
  return null;
}

function AskCard({ thread, request, name, appearance, inOwnChat, reportFailure }: AskTarget & { request: Request }) {
  const navigate = useBbNavigate();
  const { displayName } = useBotProfiles();
  const ref = useCardEnterMotion();
  const titleId = useId();
  const { interaction, item } = request;
  const { payload } = interaction;
  const { busy, resolve } = useInteractionResolver(thread.id, interaction.id);
  const approval = payload.kind === "approval" ? payload : null;
  const question = payload.kind === "user_question" ? payload.questions[0] : null;
  const title = payload.kind === "user_question" && payload.questions.length > 1 ? "Has a few questions" : question?.prompt ?? item.title;
  const context = question?.shortLabel && question.shortLabel !== title ? question.shortLabel : approval?.reason;
  const detail = approval ? approvalDetail(approval) : null;
  const [reviewing, setReviewing] = useState(false);
  const permissions = approval?.subject.kind === "permission_grant" ? approval.subject.permissions : null;
  const scope = permissions && [
    ...(permissions.fileSystem?.read.map((path) => `Read: ${path}`) ?? []),
    ...(permissions.fileSystem?.write.map((path) => `Write: ${path}`) ?? []),
    ...(permissions.network?.enabled ? ["Network access"] : []),
  ].join("\n");
  const send = (resolution: Resolution, status: string) => {
    const failureId = `native:${thread.id}/${interaction.id}`;
    reportFailure(failureId, null);
    void resolve(resolution,
      () => saveReceipt({ threadId: thread.id, interactionId: interaction.id, title, status }),
      () => reportFailure(failureId, `${displayName(name)} · Your response didn’t go through. Check the chat before trying again.`),
    );
  };

  return (
    <div
      ref={ref}
      data-ask-card={interaction.id}
      className="w-full max-w-[560px] rounded-[20px] bg-card px-4 pt-3 pb-3.5 ring-[0.5px] ring-foreground/10"
      role="group"
      aria-labelledby={titleId}
      aria-busy={busy}
    >
      <div className="flex items-center gap-1.5 text-[13px] leading-[18px] text-muted-foreground">
        <StaticAskerAvatar name={name} color={appearance?.color} eyes={appearance?.eyes} shape={appearance?.shape} eyeColor={appearance?.eyeColor} />
        <span className="min-w-0 truncate">{displayName(name)}</span>
      </div>
      <p id={titleId} className="mt-1.5 text-[15px] leading-[22px] font-medium">{title}</p>
      {context && <p className="mt-1 text-sm leading-5 text-muted-foreground">{context}</p>}
      {detail && detail !== context && (
        <p className={`mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words text-sm leading-5 text-muted-foreground ${approval?.subject.kind === "command" ? "font-mono" : ""}`}>{detail}</p>
      )}
      {payload.kind === "user_question" && (
        <QuestionForm questions={payload.questions} busy={busy} submit={(answers) => send({ kind: "user_answer", answers }, "Answered")} />
      )}
      {approval && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {scope && <button type="button" className={button} aria-expanded={reviewing} onClick={() => setReviewing(!reviewing)}>
            {reviewing ? "Hide permissions" : "Review permissions"}
          </button>}
          {scope && reviewing && <>
            <pre className="w-full whitespace-pre-wrap wrap-anywhere text-xs">{scope}</pre>
            {(["allow_once", "allow_for_session"] as const).map((decision) => approval.availableDecisions.includes(decision) &&
              <button type="button" key={decision} className={button} disabled={busy}
                onClick={() => send({ decision, grantedPermissions: permissions }, "Approved")}>
                {decision === "allow_once" ? "Allow once" : "Allow for this session"}
              </button>)}
          </>}
          {item.canApprove && (
            <button
              type="button"
              disabled={busy}
              className={`${button} bg-foreground text-background hover:bg-foreground/90`}
              onClick={() => send({ decision: "allow_once", grantedPermissions: null }, "Approved")}
            >
              Approve
            </button>
          )}
          {(item.canDeny || (permissions && approval.availableDecisions.includes("deny"))) && (
            <button type="button" disabled={busy} className={button} onClick={() => send({ decision: "deny" }, "Denied")}>Deny</button>
          )}
          {!inOwnChat && (
            <button type="button" className={button} onClick={() => navigate.toThread(thread.id)}>
              {item.canApprove || item.canDeny ? "View request" : "Review in helper chat"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function HelperAsks({ own, ...target }: AskTarget & { own: readonly Receipt[] }) {
  const { displayName } = useBotProfiles();
  const requests = useRequests(target.thread);
  const active = waitingForInput(target.thread) ? requests.filter((request) =>
    !own.some((receipt) => receipt.interactionId === request.interaction.id),
  ) : [];
  const visible = own.filter((receipt) => receipt.visible).slice(-3);
  if (!active.length && !visible.length) return null;
  return (
    <div className="grid gap-1.5">
      {active.map((request) => (
        <AskCard key={
          request.interaction.id} request={request} {...target} />
      ))}
      {visible.map((receipt) => (
        <p key={
          receipt.interactionId} title={receipt.title} className="max-w-[560px] truncate px-4 py-1 text-[13px] leading-[18px] text-muted-foreground" role="status">
          {displayName(target.name)} · {receipt.status}
        </p>
      ))}
    </div>
  );
}

function NativeAsks({ threadId, chiefThreadId, reportFailure }: { threadId: string; chiefThreadId: string | null; reportFailure: ReportFailure }) {
  const { threads } = useSidebarThreads();
  const names = useSharedNullRpcQuery(teamContract, "listTeamNames");
  const { records, names: roleNames } = useRoles();
  const { lineage } = useLineage();
  const { data: continuations } = useRoleContinuationsQuery();
  const placements = resolveTeamPlacements({
    threads,
    chiefThreadId,
    teamNames: names.data ?? {},
    roleNames,
    lineage,
  });
  const helper = threads.find((thread) => thread.id === threadId && !thread.isArchived);
  const isChief = threadId === chiefThreadId || placements.get(threadId)?.kind === "chief";
  const watched = helper ? [helper, ...(isChief ? conversationDescendants(threadId, threads, continuations ?? {}) : [])] : [];
  const settled = receiptStore.use();
  const relevant = watched.filter((thread) =>
    waitingForInput(thread) || settled.some((receipt) => receipt.threadId === thread.id && receipt.visible)
  );
  return relevant.map((thread) => {
    const role = roleOf(placements.get(thread.id));
    return (
      <HelperAsks
        reportFailure={reportFailure}
        key={thread.id}
        thread={thread}
        name={role ?? thread.displayTitle}
        appearance={records.find(({ name }) => name === role)}
        inOwnChat={thread.id === threadId}
        own={settled.filter((receipt) => receipt.threadId === thread.id)}
      />
    );
  });
}

function ChatRequests({ threadId }: { threadId: string }) {
  const { threads } = useSidebarThreads();
  const simple = useSharedNullRpcQuery(teamContract, "getSimpleMode");
  const manual = useLiveManualAsks(threads, "chat").filter((row) => row.threadId === threadId);
  // A turn can end and remove the card before its answer RPC returns.
  const [failures, setFailures] = useState<Record<string, string>>({});
  const reportFailure: ReportFailure = (id, message) => setFailures(previous => {
    if (message) return { ...previous, [id]: message };
    if (!(id in previous)) return previous;
    const next = { ...previous };
    delete next[id];
    return next;
  });
  return <div className="grid max-h-[45dvh] gap-2 overflow-y-auto px-1 py-0.5 empty:hidden">
    {Object.entries(failures).map(([id, message]) => <div key={id} role="alert" className="text-sm">
      {message}{" "}
      <button type="button" className="underline" onClick={() => reportFailure(id, null)}>Dismiss</button>
    </div>)}
    {manual.map((decision) => <ManualAskCard key={decision.id} decision={decision}
      onFailure={(message) => reportFailure(`saved:${decision.id}`, message)} />)}
    {simple.data?.on && <NativeAsks threadId={threadId} chiefThreadId={simple.data.chiefThreadId} reportFailure={reportFailure} />}
  </div>;
}

export function AskCardsBanner() {
  const { scope } = useComposer();
  if (scope.kind !== "thread") return null;
  const { threadId } = scope;
  return <ChatRequests key={threadId} threadId={threadId} />;
}
