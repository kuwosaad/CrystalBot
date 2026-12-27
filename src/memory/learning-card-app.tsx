import {
  Markdown,
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  useComposer,
  useSdk,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import { flushSync } from "react-dom";
import { learningContract, lessonActions, lessonStartPrefix, type LearningRecord } from "./learning-contract";
import { useRoles } from "../interface/simple-mode-app";
import { useAsyncAction } from "../interface/ui-shared";

const button = "min-h-9 rounded-full px-3 py-1.5 text-sm outline-none ring-1 ring-foreground/15 hover:bg-foreground/[0.08] focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 pointer-coarse:min-h-11";

type NextQuestion = NonNullable<LearningRecord["next"]>;

function startPrompt(next: NextQuestion, daysSinceLastVisit: number | null) {
  const timing = daysSinceLastVisit === null ? "" : `\nDays since last visit: ${daysSinceLastVisit}`;
  return `${lessonStartPrefix}${next.question}\nFirst move: ${next.firstMove}${timing}`;
}

async function sendLearningPrompt(composer: PluginComposerApi, text: string) {
  // Submit reads the host's rendered send state, which must see the updated draft.
  flushSync(() => composer.replace({ text, mentions: [], attachments: [] }));
  await composer.submit();
}

async function latestQuestion(sdk: ReturnType<typeof useSdk>, threadId: string) {
  const page = await sdk.threads.timeline({ threadId, segmentLimit: "3", deferContent: "false" });
  if (!("rows" in page)) return null;
  const row = [...page.rows].reverse().find((entry) => entry.kind === "conversation" && entry.role === "user"
    && entry.initiator === "user" && entry.senderThreadId === null);
  const text = row?.kind === "conversation" ? row.text.trim() : "";
  return !text.startsWith(lessonStartPrefix) && /\?["”’')\]]*$/.test(text) ? text : null;
}

type Feedback = { kind: "error" | "saved"; text: string };

export function LearningCard({ composer, next, daysSinceLastVisit, onPark, onDone }: {
  composer: PluginComposerApi | undefined;
  next: NextQuestion | null;
  daysSinceLastVisit: number | null;
  onPark?: (composer: PluginComposerApi) => Promise<boolean>;
  onDone?: () => Promise<boolean>;
}) {
  const runner = useAsyncAction<Feedback | null>(null);
  const canSend = !!composer && !runner.busy && !composer.isRunning && !composer.isSubmitting;

  async function run(action: { kind: "send"; text: string } | { kind: "park"; save: NonNullable<typeof onPark> }) {
    if (!composer) return;
    if (action.kind === "send" && (composer.isRunning || composer.isSubmitting)) return;

    await runner.run(async () => {
      if (action.kind === "park") {
        runner.setError(await action.save(composer)
          ? { kind: "saved", text: "Parked." }
          : { kind: "error", text: "Type the question you want to park in the message box." });
      } else if (!composer.isEmpty) {
        runner.setError({ kind: "error", text: "Send or clear your draft first." });
      } else if (action.text === "Done for today" && await onDone?.()) {
        runner.setError({ kind: "saved", text: "Saved. Pick up here next time." });
      } else if (composer.isEmpty && !composer.isRunning && !composer.isSubmitting) {
        await sendLearningPrompt(composer, action.text);
      } else {
        runner.setError({ kind: "error", text: "Finish the current message before sending." });
      }
    }, () => ({
      kind: "error",
      text: action.kind === "park" ? "Couldn’t park that question. Try again." : "Couldn’t send that. Try again.",
    }));
  }

  return (
    <section aria-label="Learning" className="rounded-2xl bg-card px-3 py-2 ring-1 ring-foreground/10">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 break-words text-sm">
          {next ? (
            <>
              <span className="font-semibold">Pick up here</span>
              <Markdown content={next.question} className="[&_p]:my-0" />
            </>
          ) : <span className="text-muted-foreground">No question saved yet.</span>}
        </div>
        {next && <button type="button" className={`${button} shrink-0 bg-foreground text-background hover:bg-foreground/90`} disabled={!canSend}
          onClick={() => void run({ kind: "send", text: startPrompt(next, daysSinceLastVisit) })}>Start</button>}
      </div>
      {onPark && <details className="mt-1">
        <summary className="w-fit cursor-pointer rounded-sm py-1 text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">Lesson actions</summary>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {lessonActions.map((action) => <button type="button" key={action} className={button} disabled={!canSend}
            onClick={() => void run({ kind: "send", text: action })}>{action}</button>)}
          <button type="button" className={button} disabled={!composer || runner.busy}
            onClick={() => void run({ kind: "park", save: onPark })}>Park this</button>
        </div>
      </details>}
      {runner.error && <p role={runner.error.kind === "error" ? "alert" : "status"} className={`mt-1 text-sm ${runner.error.kind === "error" ? "text-destructive" : "text-muted-foreground"}`}>{runner.error.text}</p>}
    </section>
  );
}

function ThreadLearningCard({ threadId }: { threadId: string }) {
  const composer = useComposer();
  const sdk = useSdk();
  const roles = useRoles();
  const mayLearn = !roles.loaded || roles.records.some((role) => role.learning);
  const learning = useRpcQuery({ contract: learningContract, method: "getLearning", input: { threadId }, enabled: mayLearn });
  const park = useRpcMutation({ contract: learningContract, method: "parkLearning" });
  const done = useRpcMutation({ contract: learningContract, method: "finishUnattemptedLearning" });
  if (!learning.data?.enabled) return null;

  async function parkQuestion(current: PluginComposerApi) {
    const draft = current.draft;
    const usesDraft = draft.text.trim();
    const canClearDraft = usesDraft && !draft.mentions.length && !current.attachmentCount;
    const question = usesDraft || await latestQuestion(sdk, threadId);
    if (!question) return false;
    await park.mutate({ threadId, question });
    if (canClearDraft && current.draft.text === draft.text && !current.draft.mentions.length && !current.attachmentCount) {
      current.replace({ text: "", mentions: [] });
    }
    return true;
  }

  return <LearningCard composer={composer} next={learning.data.next}
    daysSinceLastVisit={learning.data.daysSinceLastVisit} onPark={parkQuestion}
    onDone={async () => (await done.mutate({ threadId })).saved} />;
}

export function LearningCardBanner() {
  const { scope } = useComposer();
  return scope.kind === "thread" ? <ThreadLearningCard key={
    scope.threadId} threadId={scope.threadId} /> : null;
}
