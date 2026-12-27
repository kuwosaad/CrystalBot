import { experimental_useSidebarThreads, useComposer, useSdk } from "@get-bb/plugin-sdk/app";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// BB swaps Stop for Send as the draft changes. Only suppress our fallback
// while this composer's native button is actually usable.
function useStopPlacement(anchor: RefObject<HTMLDivElement | null>) {
  const [available, setAvailable] = useState(false);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const composer = anchor.current?.closest("[data-app-composer]");
    if (!composer) return;
    let button: HTMLButtonElement | null;
    let row: HTMLElement | null;
    const sync = () => {
      button = composer.querySelector<HTMLButtonElement>(
        'button[data-promptbox-submit-action][aria-label="Stop run"]:enabled',
      );
      setAvailable(!!button && !button.closest('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"]') &&
        (button.checkVisibility?.({ visibilityProperty: true }) ?? getComputedStyle(button).display !== "none"));
      row = composer.querySelector<HTMLElement>(
        'form[data-promptbox]:has([data-focus-tools]) [data-promptbox-action-row] > [data-promptbox-standard-actions]:has(> [data-promptbox-submit-group] [type="submit"])',
      );
      setActions(row && row.checkVisibility?.({ visibilityProperty: true }) !== false ? row : null);
    };
    sync();
    const observer = new MutationObserver(records => {
      // Only the controls and their ancestors can directly hide them.
      // Keep structural and semantic changes synchronous, including Stop → Send.
      if (records.some(({ attributeName, target }) =>
        (attributeName !== "class" && attributeName !== "style") ||
        target.contains(button) || target.contains(row)
      )) sync();
    });
    observer.observe(composer, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["aria-label", "aria-disabled", "disabled", "aria-hidden", "hidden", "inert", "class", "style"],
    });
    window.addEventListener("resize", sync);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, [anchor]);
  return { available, actions };
}

export function ComposerStop() {
  const { scope, isRunning } = useComposer();
  if (scope.kind !== "thread" || !isRunning) return null;
  return <StopControl key={
    scope.threadId} threadId={scope.threadId} />;
}

const waiting = "Waiting for the host. Queue your next prompt only once.";

function StopControl({ threadId }: { threadId: string }) {
  const sdk = useSdk();
  const { threads } = experimental_useSidebarThreads();
  const status = threads.find(t => t.id === threadId)?.status;
  const [confirmed, setConfirmed] = useState<{ status: typeof status; stopping: boolean; message: string }>();
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const { available: nativeStop, actions } = useStopPlacement(anchor);
  useLayoutEffect(() => () => request.current?.abort(), []);

  const result = confirmed?.status === status ? confirmed : undefined;
  const stopping = result?.stopping ?? (status === "stopping");
  const statusText = busy ? "Checking…" : result?.message || (stopping ? waiting : "");
  const showStopButton = stopping || !nativeStop;

  async function run(action: "check" | "stop") {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    // Some host calls keep waiting after abort. Release only our controls.
    const timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      controller.abort();
      request.current = null;
      setBusy(false);
      setConfirmed({ status, stopping, message: "Couldn’t confirm status. The host hasn’t responded." });
    }, 10000);
    const args = { threadId, signal: controller.signal };
    try {
      const thread = await sdk.threads.get(args);
      controller.signal.throwIfAborted();
      if (thread.id !== threadId) throw new Error("Unexpected thread");
      const pending = thread.status === "stopping";
      if (action === "check") {
        const queue = await sdk.threads.queuedMessages.list(args);
        controller.signal.throwIfAborted();
        const hint = queue.length ? "Don’t resend queued prompts." : "Keep your draft until BB responds.";
        setConfirmed({ status, stopping: pending, message: `Last check · ${thread.status} · ${queue.length} in queue. ${hint}` });
        return;
      }
      // BB stops by thread ID. Never retry a previous stop against a newly active turn.
      if (stopping !== pending || (!pending && thread.status !== "active" && thread.status !== "starting")) {
        setConfirmed({ status, stopping: pending, message: "Status changed. Check the chat before trying again." });
        return;
      }
      await sdk.threads.stop(args);
      controller.signal.throwIfAborted();
      const latest = await sdk.threads.get(args);
      controller.signal.throwIfAborted();
      setConfirmed({
        status, stopping: latest.status === "stopping",
        message: latest.status === "stopping" ? waiting : `BB reports ${latest.status}. Check the queue before sending again.`,
      });
    } catch {
      if (controller.signal.aborted) return;
      setConfirmed({ status, stopping, message: "Couldn’t confirm status. Check the connection and try again." });
    } finally {
      clearTimeout(timer);
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  if (!showStopButton && !statusText) return <div hidden ref={anchor} />;
  if (actions && showStopButton && !statusText) {
    return <div hidden ref={anchor}>{createPortal(
      <button type="button" aria-label="Stop" title="Stop" data-focus-stop=""
        className="order-first grid size-9 place-items-center rounded-full bg-foreground/10 hover:bg-foreground/20 max-md:size-11"
        onClick={() => run("stop")}>
        <span aria-hidden="true" className="size-3 rounded-[3px] bg-foreground" />
      </button>, actions,
    )}</div>;
  }

  return (
    <div ref={anchor} className="flex flex-wrap items-center justify-end gap-2 text-xs" data-composer-stop="">
      <span role="status" className="min-w-32 flex-1 rounded-lg bg-background text-foreground empty:hidden px-2 py-1">
        {statusText}
      </span>
      {showStopButton && (
        <div className="flex gap-1">
          {stopping && <button type="button" disabled={busy} onClick={() => run("check")}
            className="min-h-11 rounded-xl bg-background px-3 text-foreground">Check status</button>}
          <button type="button" disabled={busy} onClick={() => run("stop")}
            className="min-h-11 rounded-xl bg-foreground px-4 font-medium text-background disabled:opacity-70">
            {stopping ? "Retry stop" : "Stop"}
          </button>
        </div>
      )}
    </div>
  );
}
