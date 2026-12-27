import { experimental_useRpcMutation as useRpcMutation, useComposer, type PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import { useRef, useState } from "react";
import { askChiefContract } from "./ask-chief-contract";
import { useAsyncAction } from "../interface/ui-shared";

const RESULT_TEXT = {
  sent: "Sent to the Chief.",
  queued: "Queued for the Chief. It reads this after its current turn.",
  duplicate: "Already sent. The Chief has this request.",
  unconfirmed: "Delivery unconfirmed. Check the Chief’s chat and queue. Only if it never arrived, reopen Ask Chief and reword the request.",
} as const;
const BUTTON = "inline-flex min-h-11 items-center rounded-full px-4 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:min-h-8 sm:px-3";
// The popup can close before a reply arrives. Keep only a fingerprint and
// request ID in this tab until the server confirms delivery.
async function pendingRequest(threadId: string, text: string) {
  // Without Web Crypto, let the server derive a stable ID from the same input.
  if (!crypto.subtle) return;
  const bytes = new TextEncoder().encode(threadId + "\n" + text);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const key =
    "running-threads-plus:ask-chief:" + btoa(String.fromCharCode(...digest));
  let requestId: string;
  try {
    requestId = sessionStorage.getItem(key) ?? crypto.randomUUID();
    sessionStorage.setItem(key, requestId);
  } catch {
    // If this tab cannot remember a retry, use the server's stable fallback.
    return;
  }
  return {
    requestId,
    confirm() {
      try {
        if (sessionStorage.getItem(key) === requestId) sessionStorage.removeItem(key);
      } catch {
        // A delivered message must stay confirmed even when tab storage is blocked.
      }
    },
  };
}

// Without durable tab storage the server's default receipt protects the first
// send across reloads. Only an explicit repeat gets a new ID. Retain that ID
// across popup remounts by receipt, never by the private request text.
const repeats = new Map<string, string>();
function pendingRepeat(receipt: string) {
  const requestId = repeats.get(receipt) ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, "0")).join("");
  repeats.set(receipt, requestId);
  return {
    requestId,
    confirm() {
      if (repeats.get(receipt) === requestId) repeats.delete(receipt);
    },
  };
}

/** Opened from the composer's + menu. bb places it, and shows it as a drawer on phones. */
function AskChiefPopup() {
  const composer = useComposer();
  const threadId = composer.scope.kind === "thread" ? composer.scope.threadId : "";
  const mutation = useRpcMutation({ contract: askChiefContract, method: "askChief" });
  const [text, setText] = useState(() => composer.text);
  const [result, setResult] = useState<keyof typeof RESULT_TEXT | null>(null);
  const [repeat, setRepeat] = useState<{ threadId: string; text: string; receipt: string } | null>(null);
  const receipt = repeat?.threadId === threadId && repeat.text === text ? repeat.receipt : null;
  const retry = receipt && repeats.has(receipt);
  const action = useAsyncAction<string | null>(null);
  // An RPC error may follow acceptance. Only the original text can retry that id.
  const attempted = useRef<string | null>(null);
  const busy = mutation.isPending || action.busy;

  const send = () => action.run(async () => {
    const trimmed = text.trim();
    attempted.current = text;
    const pending = receipt ? pendingRepeat(receipt) : await pendingRequest(threadId, trimmed);
    const sent = await mutation.mutate({ threadId, text: trimmed, ...(pending ? { requestId: pending.requestId } : {}) });
    if (!pending && sent.state === "duplicate") {
      attempted.current = null;
      setRepeat({ threadId, text, receipt: sent.requestId });
      setResult(sent.state);
      return;
    }
    setRepeat(null);
    if (sent.state === "refused") {
      pending?.confirm();
      attempted.current = null;
      setResult(null);
      action.setError(sent.message);
      return;
    }
    setResult(sent.state);
    if (sent.state !== "unconfirmed") {
      // The request is out. Empty the composer only when it still holds what was sent.
      composer.replace((draft) => draft.text === text && !draft.mentions.length && !draft.attachments.length
        ? { text: "", mentions: [] } : draft);
      setText((latest) => latest === text ? "" : latest);
      attempted.current = null;
      pending?.confirm();
    }
  }, (cause) => (cause instanceof Error ? cause.message : "The request didn't go through."));

  const sendLabel = retry ? "Retry same request" : receipt ? "Send as new request" : "Send to Chief";
  const editedAfterError = Boolean(action.error) && attempted.current !== null && attempted.current !== text;
  return <div data-ask-chief="" className="w-full p-3 text-popover-foreground sm:w-80">
    <p className="m-0 mb-2 text-sm">Ask the Chief to take this on. It replies here.</p>
    <textarea aria-label="Request for the Chief" autoFocus value={text} onChange={(event) => {
      setText(event.target.value);
      if (attempted.current === null) {
        action.setError(null);
        setRepeat(null);
      }
      if (result !== "unconfirmed") setResult(null);
    }} maxLength={4000} rows={4} className="w-full resize-none rounded-md border border-border bg-background p-2 text-base sm:text-sm" placeholder="What do you need the Chief to do?" />
    <div className="mt-2 flex gap-2">
      <button type="button" disabled={busy || !text.trim() || result === "unconfirmed" || editedAfterError} onClick={() => void send()} className={`${BUTTON} bg-foreground font-medium text-background`}>{busy ? "Sending…" : sendLabel}</button>
      <button type="button" onClick={() => composer.experimental_closePopup()} className={`${BUTTON} hover:bg-accent`}>Close</button>
    </div>
    {result && <p role="status" className="m-0 mt-2 text-xs text-muted-foreground">
      {receipt
        ? retry ? "Delivery wasn’t confirmed. Retry uses the same request." : "Already sent once. Check the Chief’s chat before asking again."
        : RESULT_TEXT[result] + (text && result !== "unconfirmed" ? " Your edits haven’t been sent." : "")}
    </p>}
    {action.error && <p role="alert" className="m-0 mt-2 text-xs text-destructive">{editedAfterError ? "Check the Chief’s chat before sending an edited request. Restore the original text to retry." : action.error}</p>}
  </div>;
}

export function registerAskChief(app: PluginAppBuilder) {
  app.composer.customize({
    id: "ask-chief",
    scopes: ["thread"],
    plusMenu: [{
      id: "ask-chief",
      label: "Ask Chief",
      icon: "ListTodo",
      description: "Send a request from a bot's chat to the Chief",
      disabled: (composer) => composer.scope.kind !== "thread",
      run: ({ composer }) => { composer.experimental_openPopup("ask-chief"); },
    }],
    experimental_popups: [{ id: "ask-chief", label: "Ask Chief", component: AskChiefPopup }],
  });
}
