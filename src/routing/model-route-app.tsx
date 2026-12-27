import {
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  useBbNavigate,
  useComposer,
  type ComposerDraftSnapshot,
  type PluginAppBuilder,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CHIEF_VIEW_PATH, ROLE_SWITCH_VIEW_PATH, useCoordinator } from "../chat/chat-view-app";
import { labelFor } from "./model-labels";
import { classifyPick, createCarryStore, isAlreadyOnModel, isEmptyDraft, pickKey, sameDraft, toPick, type ModelPick } from "./model-route";
import { roleSwitchContract, SWITCH_BUSY_MESSAGES } from "../bots/role-switch";
import { useAsyncAction, useStyleSheet } from "../interface/ui-shared";

const ROLE_CHANGED = "hotz:role-conversation-changed";
const EMPTY_DRAFT = { text: "", mentions: [], attachments: [] };
const CHIEF_BUSY_STYLE_ID = "bb-chief-busy-notice-css";
const CHIEF_BUSY_CSS = `
[data-chief-busy] { display:flex; align-items:center; gap:9px; width:fit-content; max-width:100%; padding:3px 4px 3px 13px; border-radius:18px; border:1px solid var(--border); color:var(--popover-foreground); background:var(--popover); font-size:13px; line-height:19px; }
[data-chief-busy] button { display:grid; place-items:center; width:32px; height:32px; flex:none; border-radius:50%; cursor:pointer; }
[data-chief-busy] button:hover { background:var(--accent) }
[data-chief-busy] button:focus-visible { outline:2px solid currentColor; outline-offset:-2px }
@media (pointer:coarse), (max-width:640px) {
  [data-chief-busy] { padding-block:7px }
  [data-chief-busy] button { width:44px; height:44px }
}
`;

/** Drafts waiting for the linked chat a harness switch opened. */
export const draftCarries = createCarryStore<ComposerDraftSnapshot>();

type Route = "chief" | "chat";
/** What the chat really runs on, from the server. */
export interface Home { providerId: string; model: string | null; reasoningLevel?: string }

/**
 * bb's own provider/model picker is the only model control. This bridge sits in
 * every thread composer and follows what the user picks there:
 * - same harness: the guarded in-place switch (the Chief is a bot, so the same one);
 * - another harness: reset bb’s picker and continue Chief automatically. Unassigned standalone chats keep bb’s native
 *   handoff when it supplies the source pill. Otherwise offer a linked
 *   continuation. bb starts its own handoff the moment the harness is picked,
 *   and no supported API lets a plugin hold a send until the picker is back,
 *   so the box says plainly what a send would do in the meantime.
 */
function ModelRouteBridge() {
  const composer = useComposer();
  const threadId = composer.scope.kind === "thread" ? composer.scope.threadId : "";
  const { current } = useCoordinator();
  const isChief = !!threadId && current?.threadId === threadId;
  const target = useRpcQuery({ contract: roleSwitchContract, method: "roleSwitchTarget", input: { threadId } });
  const execution = useRpcQuery({ contract: roleSwitchContract, method: "threadExecution", input: { threadId } });

  // A draft carried over from the chat this one continues. Only into an empty
  // composer, and the earlier chat is cleared only once the draft is here.
  // The new composer may mount before the switch returns.
  const carry = useSyncExternalStore(draftCarries.subscribe, () => draftCarries.peek(threadId));
  useEffect(() => {
    if (!carry || draftCarries.peek(threadId) !== carry) return;
    try {
      if (isEmptyDraft(composer.draft)) {
        composer.replace(now => isEmptyDraft(now) ? { text: carry.draft.text, mentions: carry.draft.mentions, attachments: carry.draft.attachments } : now);
      }
      if (sameDraft(composer.draft, carry.draft)) {
        draftCarries.take(threadId);
        carry.clearSource();
      } else if (!isEmptyDraft(composer.draft)) {
        draftCarries.take(threadId); // Never replace a newer draft.
      }
    } catch {
      // Leave the source intact and retry on remount.
    }
  }, [threadId, carry, composer.draft]);

  const route: Route | null = !threadId ? null : isChief ? "chief" : target.data?.available ? "chat" : null;
  const home = execution.data;
  // Until the server says what the chat runs on there is nothing to compare a pick
  // with; the router mounts then and treats a picker that already moved as a pick.
  if (!route || !home) return null;
  return <ModelRouter key={`${route}:${threadId}`} composer={composer} threadId={threadId} route={route} home={home} allowNative={target.data?.allowNative === true} />;
}

function errorText(cause: unknown, fallback: string) {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

function homePick(home: Home): ModelPick {
  return { providerId: home.providerId, model: home.model ?? "", ...(home.reasoningLevel ? { reasoningLevel: home.reasoningLevel } : {}) };
}

function switchPayload(pick: ModelPick, includeReasoning = true) {
  return { providerId: pick.providerId, model: pick.model, ...(includeReasoning && pick.reasoningLevel ? { reasoningLevel: pick.reasoningLevel } : {}) };
}

// bb inserts the source pill one render before it changes provider. Match
// both the exact added block and its structured mention, never text alone.
function startsWithSource(draft: ComposerDraftSnapshot, threadId: string) {
  const first = draft.mentions[0];
  const source = `Continue from @thread:${threadId}`;
  return first?.kind === "thread" && first.threadId === threadId && first.from === 14 &&
    first.to === source.length && draft.text.startsWith(source);
}

function hasHandoffPrefix(now: ComposerDraftSnapshot, before: ComposerDraftSnapshot, threadId: string) {
  const prefix = `Continue from @thread:${threadId}\n\n`;
  return startsWithSource(now, threadId) && now.text === prefix + before.text &&
    now.mentions.length === before.mentions.length + 1 &&
    now.mentions.slice(1).every((mention, index) => {
      const prior = before.mentions[index];
      return mention.from === prior.from + prefix.length && mention.to === prior.to + prefix.length &&
        JSON.stringify({ ...mention, from: prior.from, to: prior.to }) === JSON.stringify(prior);
    }) && JSON.stringify(now.attachments) === JSON.stringify(before.attachments);
}

type Reset = "idle" | "pending" | "failed";

function ChiefBusyNotice({ onDismiss }: { onDismiss: (previous: HTMLElement | null) => void }) {
  const previous = useRef<HTMLElement | null>(null);
  const dismiss = () => onDismiss(previous.current);
  useStyleSheet(CHIEF_BUSY_STYLE_ID, CHIEF_BUSY_CSS);
  return (
    <div data-chief-busy="" onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); dismiss(); }
    }}>
      <svg aria-hidden="true" className="size-4 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
        <circle cx="8" cy="8" r="6.5" /><path d="M8 4.5V8l2.5 1.5" />
      </svg>
      <span role="status" aria-atomic="true">Chief is busy. Your model hasn’t changed. Try again when the work finishes.</span>
      <button type="button" aria-label="Dismiss model notice" onClick={dismiss}
        onFocus={({ relatedTarget }) => { previous.current = relatedTarget instanceof HTMLElement ? relatedTarget : null; }}>
        <svg aria-hidden="true" className="size-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="m4 4 8 8m0-8-8 8" />
        </svg>
      </button>
    </div>
  );
}

export function ModelRouter({ composer, threadId, route, home, allowNative = false }: { allowNative?: boolean; composer: PluginComposerApi; threadId: string; route: Route; home: Home }) {
  const navigate = useBbNavigate();
  const chatSwitch = useRpcMutation({ contract: roleSwitchContract, method: "switchRoleModel" });
  const pick = toPick(composer.selection);
  const key = pickKey(pick);
  const homeKey = pickKey(homePick(home));
  /** What this chat runs on. Always the server's answer, or a switch that just succeeded. */
  const baseline = useRef<ModelPick>(homePick(home));
  /** The draft while the picker showed this chat's own harness. */
  const draftBefore = useRef<ComposerDraftSnapshot | null>(null);
  const nativeHandoff = useRef(false);
  const [offer, setOffer] = useState<ModelPick | null>(null);
  const action = useAsyncAction<string | null>(null);
  const { busy: working, error, setError } = action;
  const [reset, setReset] = useState<Reset>("idle");
  const [switching, setSwitching] = useState(false);
  const latest = useRef(composer);
  latest.current = composer;
  const [chiefBusy, setChiefBusy] = useState(false);
  const failedRestore = useRef<string | null>(null);
  const [draftChanged, setDraftChanged] = useState(false);
  const continueRef = useRef<HTMLButtonElement>(null);

  // A newer answer from the server wins (another window may have switched).
  useEffect(() => {
    if (!working) baseline.current = homePick(home);
  }, [homeKey]);

  // A late refusal can arrive after the turn has finished or the model has changed.
  const executionVersion = useRef(0);
  useEffect(() => {
    executionVersion.current++;
    setChiefBusy(false);
  }, [homeKey, composer.isRunning]);

  async function putBack(inPlace = false) {
    const to = baseline.current;
    if (!inPlace) setReset("pending");
    try {
      const restored = await composer.setSelection({ providerId: to.providerId, ...(to.model ? { model: to.model } : {}), ...(to.reasoningLevel ? { reasoningLevel: to.reasoningLevel } : {}) });
      if (route === "chief" && restored.providerId !== to.providerId) throw new Error("Exit handoff before sending.");
      setReset("idle");
      const before = draftBefore.current;
      let changed = !!before && !sameDraft(before, latest.current.draft);
      if (route === "chief" && before && changed && hasHandoffPrefix(latest.current.draft, before, threadId)) {
        latest.current.replace(now => {
          if (!hasHandoffPrefix(now, before, threadId)) return now;
          changed = false;
          return before;
        });
      }
      setDraftChanged(changed);
      return !changed;
    } catch (cause) {
      if (inPlace) {
        // Do not resubmit the rejected pick if the host could not restore it.
        failedRestore.current = key;
        setError("The model didn’t change. Choose the previous model again before sending.");
        return;
      }
      setReset("failed");
      setError(errorText(cause, "Couldn't put the model picker back."));
    }
  }

  async function changeInPlace(next: ModelPick, reasoningChanged: boolean) {
    const version = executionVersion.current;
    await action.run(async () => {
      try {
        await chatSwitch.mutate({ threadId, ...switchPayload(next, route === "chat" || reasoningChanged) });
        window.dispatchEvent(new Event(ROLE_CHANGED));
        baseline.current = next;
      } catch (cause) {
        const message = errorText(cause, "The model didn't change.");
        if (isAlreadyOnModel(message)) baseline.current = next;
        else {
          const busy = route === "chief" && SWITCH_BUSY_MESSAGES.includes(message);
          if (!busy) setError(route === "chief" ? message : `${message} The picker goes back to ${labelFor(baseline.current.providerId, baseline.current.model)}.`);
          await putBack(true);
          if (busy && !failedRestore.current && version === executionVersion.current) setChiefBusy(true);
        }
      }
    });
  }

  // Compare the picker with what the chat runs on: on mount (a pick made while
  // this was loading counts), on every pick, and again when a switch finishes.
  useEffect(() => {
    if (!pick || working || reset === "pending") return;
    if (failedRestore.current === key) return;
    if (failedRestore.current) { failedRestore.current = null; setError(null); }
    const change = classifyPick(baseline.current, pick);
    // bb owns New thread until Exit handoff, even if the user edits the
    // source pill or changes reasoning after choosing the other provider.
    if (change.kind !== "cross-provider") nativeHandoff.current = false;
    else if (route === "chat" && allowNative && (nativeHandoff.current || startsWithSource(composer.draft, threadId))) {
      nativeHandoff.current = true;
      setOffer(null);
      setError(null);
      setDraftChanged(false);
      setReset("idle");
      return;
    }
    if (change.kind === "none") {
      // The user left bb's handoff themselves (Exit handoff): the warning no longer applies.
      if (reset === "failed") { setReset("idle"); setError(null); }
      return;
    }
    setChiefBusy(false);
    if (change.kind === "same-provider") { void changeInPlace(change.pick, change.reasoningChanged); return; }
    if (reset === "failed") return; // Already told; the user decides (Exit handoff or Continue).
    setError(null);
    setDraftChanged(false);
    if (route === "chief") {
      // A stored handoff on mount is not a fresh pick. Restore it without spawning.
      if (!draftBefore.current) { void putBack(); return; }
      void action.run(async () => {
        if (!await putBack()) return;
        setSwitching(true);
        try {
          const result = await chatSwitch.mutate({ threadId, ...switchPayload(change.pick) });
          window.dispatchEvent(new Event(ROLE_CHANGED));
          carryDraft(result.threadId, latest.current.draft);
          navigate.toPluginPanel(CHIEF_VIEW_PATH);
        } finally {
          setSwitching(false);
        }
      }, cause => errorText(cause, "Chief couldn’t switch. Try again."));
      return;
    }
    setOffer(change.pick);
    void putBack();
  }, [key, homeKey, working, reset, allowNative]);

  useEffect(() => {
    if (pick?.providerId !== baseline.current.providerId || reset !== "idle") return;
    if (route === "chief" && draftBefore.current && hasHandoffPrefix(composer.draft, draftBefore.current, threadId)) return;
    draftBefore.current = composer.draft;
  }, [composer.draft, key, reset]);

  useEffect(() => {
    if (offer) continueRef.current?.focus();
  }, [offer]);

  const continueOn = (next: ModelPick) => action.run(async () => {
    const draft = composer.draft;
    if (route !== "chat") return;
    const result = await chatSwitch.mutate({ threadId, ...switchPayload(next) });
    window.dispatchEvent(new Event(ROLE_CHANGED));
    carryDraft(result.threadId, draft);
    if (result.threadId !== threadId) navigate.toPluginPanel(ROLE_SWITCH_VIEW_PATH, { subPath: result.rootId });
    setOffer(null);
    setDraftChanged(false);
  }, (cause) => errorText(cause, "The switch didn't go through."));

  function carryDraft(nextThreadId: string, draft: ComposerDraftSnapshot) {
    if (nextThreadId === threadId || isEmptyDraft(draft)) return;
    draftCarries.put(nextThreadId, {
      draft,
      clearSource: () => {
        // One atomic check: anything typed or attached since the copy stays.
        try { composer.replace((now) => sameDraft(now, draft) ? EMPTY_DRAFT : now); } catch { /* that chat closed */ }
      },
    });
  }

  if (switching || (route === "chief" && reset === "pending")) {
    return <div role="status" className="w-fit rounded-full border border-border bg-popover px-3 py-1 text-[13px] text-popover-foreground">
      {switching ? "Switching Chief…" : "Switching Chief… Wait before sending."}
    </div>;
  }
  if (!offer && !error && reset === "idle" && !draftChanged && !chiefBusy) return null;
  const notice = chiefBusy && <ChiefBusyNotice onDismiss={(previous) => {
    setChiefBusy(false);
    if (previous?.isConnected) previous.focus({ preventScroll: true });
    else composer.focus();
  }} />;
  if (notice && !draftChanged && !offer && !error) return notice;
  const currentLabel = labelFor(baseline.current.providerId, baseline.current.model);
  const button = "inline-flex min-h-11 items-center rounded-full px-4 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 sm:min-h-8 sm:px-3";
  return (
    <div
      data-model-route=""
      role="group"
      aria-label="Change harness"
      onKeyDown={(event) => { if (event.key === "Escape" && offer && !working) { event.stopPropagation(); setOffer(null); composer.focus(); } }}
      className="rounded-[14px] border border-border bg-popover p-3 text-popover-foreground"
    >
      {notice}
      {offer && (
        <>
          <p className="m-0 text-sm">Continue on <span className="font-medium">{labelFor(offer.providerId, offer.model)}</span>?</p>
          <p className="m-0 mt-1 text-xs leading-5 text-muted-foreground">
            This continues in a new linked chat with a summary of this one. Earlier messages stay above. It isn't the same native chat.
            {isEmptyDraft(composer.draft) ? "" : " Your draft comes along as it is now."}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button ref={continueRef} type="button" disabled={working || reset === "pending"} onClick={() => void continueOn(offer)} className={`${button} bg-foreground font-medium text-background hover:opacity-90`}>
              {working ? "Switching…" : `Continue on ${labelFor(offer.providerId, offer.model)}`}
            </button>
            <button type="button" disabled={working} onClick={() => { setOffer(null); setError(null); composer.focus(); }} className={`${button} text-muted-foreground hover:bg-accent`}>
              Stay on {currentLabel}
            </button>
          </div>
        </>
      )}
      {reset !== "idle" && (
        <p role="status" data-model-route-reset={reset} className="m-0 mt-2 text-xs leading-5 text-[#b86e00]">
          {reset === "pending"
            ? `Putting the picker back on ${currentLabel}. Until it's back, sending starts bb's own handoff: a separate chat that isn't linked here.`
            : `The picker is still on another harness. Sending now starts bb's own handoff, a separate chat that isn't linked here. Use Exit handoff to stay on ${currentLabel}.`}
        </p>
      )}
      {draftChanged && (
        <p role="status" data-model-route-draft-changed="" className="m-0 mt-2 text-xs leading-5 text-muted-foreground">bb changed your message when the harness was picked. Check it before sending.</p>
      )}
      {error && (
        <div className="mt-2 flex items-start gap-2">
          <p role="alert" className="m-0 flex-1 text-xs leading-5 text-destructive">{error}</p>
          {!offer && <button type="button" onClick={() => setError(null)} className={`${button} -my-2 text-muted-foreground hover:bg-accent`}>Dismiss</button>}
        </div>
      )}
    </div>
  );
}

export function registerModelRoute(app: PluginAppBuilder) {
  app.composer.customize({ id: "model-route", scopes: ["thread"], banners: [{ id: "model-route", chrome: "bare", component: ModelRouteBridge }] });
}
