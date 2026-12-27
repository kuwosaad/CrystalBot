import { useComposer, useSdk, type ComposerCustomization } from "@get-bb/plugin-sdk/app";
import { useLayoutEffect, useRef } from "react";
import { useHotzTrial } from "./hotz-trial-app";

type Queue = ReturnType<typeof useSdk>["threads"]["queuedMessages"];
type Entry = Awaited<ReturnType<Queue["list"]>>[number];

// BB's preview also says "(empty message)" for some images. Only suppress our
// own private deliveries, and only while they wait for this turn to finish.
export function internal(entry: Entry, threadId: string) {
  return entry.threadId === threadId && entry.origin === "plugin" && entry.originPluginId === "running-threads-plus" &&
    entry.initiator === "user" && entry.senderThreadId === null && entry.payload.kind === "inline" &&
    entry.state === "waiting" && entry.waitingOn?.kind === "thread-busy" && entry.failureReason === null &&
    entry.systemNotice === null && entry.sendAt === null && entry.groupWithNext === false && entry.editable === true &&
    entry.content.length === 1 && entry.content[0].type === "text" && entry.content[0].visibility === "agent-only" &&
    entry.content[0].mentions.length === 0 && entry.content[0].text.trim().length > 0;
}

const panels = new Map<HTMLElement, { threadId: string; reveal: () => void }>();
const selector = 'section[aria-label="Queued messages"]';
export function watchQueue(composer: HTMLElement, threadId: string, queue: Pick<Queue, "list">, sdk: Pick<ReturnType<typeof useSdk>, "subscribe">) {
  let current: HTMLElement | null = null;
  let revealed: HTMLElement | null = null;
  let version = 0;
  function restore() {
    version++;
    if (current && panels.delete(current)) {
      current.style.removeProperty("display");
      current.removeAttribute("data-classic-queue-hidden");
    }
  }
  function check() {
    restore();
    const matches = composer.querySelectorAll<HTMLElement>(selector);
    current = matches.length === 1 ? matches[0] : null;
    const panel = current;
    if (!panel || revealed === panel || panel.style.display || panel.contains(document.activeElement) ||
        panel.querySelector("[data-queued-message-inline-editor],[data-queued-message-attachment],[data-queued-message-processing],[data-queued-message-system-notice],[data-queued-message-failed]")) return;
    const toggle = panel.querySelector<HTMLButtonElement>(":scope > header[data-queued-messages-mode] > button[aria-expanded]");
    const rows = Array.from(panel.querySelectorAll<HTMLElement>("li[data-queued-message-row]"));
    if (!toggle || toggle.disabled || !rows.length || rows.some(row => !row.dataset.queuedMessageId || !row.querySelector('[title="(empty message)"]'))) return;
    const request = version;
    queue.list({ threadId }).then(entries => {
      if (request !== version || !panel.isConnected || panel.contains(document.activeElement) ||
          entries.length !== rows.length || !entries.every((entry, i) =>
            entry.id === rows[i].dataset.queuedMessageId && internal(entry, threadId))) return;
      panels.set(panel, { threadId, reveal() {
        revealed = panel;
        restore();
        if (toggle.ariaExpanded === "false") toggle.click();
        requestAnimationFrame(() => toggle.focus());
      } });
      panel.style.display = "none";
      panel.setAttribute("data-classic-queue-hidden", "");
    }).catch(() => { /* Leave native controls visible on stale or unavailable data. */ });
  }
  const observer = new MutationObserver(records => {
    if (records.some(record => {
      const nodes = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
      // Hiding an overflowing queue removes its fade. Rechecking that decoration
      // would show the panel again, remount the fade and start another read.
      if (nodes.length && nodes.every(node =>
        node instanceof Element && node.matches('[data-overflow-fade][aria-hidden="true"]'))) return false;
      return current?.contains(record.target) ||
        (record.target instanceof Element && record.target.matches(selector)) ||
        nodes.some(node => node instanceof Element && (node.matches(selector) || node.querySelector(selector)));
    })) check();
  });
  observer.observe(composer, { childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["title", "disabled", "data-queued-message-id", "data-queued-message-failed", "data-queued-message-processing", "data-queued-message-inline-editor", "data-queued-message-attachment", "data-queued-message-system-notice", "aria-label"] });
  // Same-ID edits can have an identical preview (including an image).
  const unsubscribe = sdk.subscribe({ event: "thread:changed", threadId, callback(event) {
    if (event.changes.includes("queue-changed")) check();
  } });
  check();
  return () => { unsubscribe(); observer.disconnect(); restore(); };
}

function QueueBridge() {
  const { scope } = useComposer();
  const sdk = useSdk();
  const trial = useHotzTrial();
  const anchor = useRef<HTMLSpanElement>(null);
  const id = scope.kind === "thread" ? scope.threadId : null;
  useLayoutEffect(() => {
    const composer = anchor.current?.closest<HTMLElement>("[data-app-composer]");
    if (composer && id && !trial) return watchQueue(composer, id, sdk.threads.queuedMessages, sdk);
  }, [id, trial, sdk]);
  return <span hidden ref={anchor} />;
}

export const classicQueue: ComposerCustomization = {
  id: "classic-queue", scopes: ["thread"],
  banners: [{ id: "classic-queue", chrome: "bare", component: QueueBridge }],
  plusMenu: [{
    id: "show-internal-queue", label: "Show internal queue", icon: "ListTodo",
    disabled: ({ scope }) => scope.kind !== "thread" || !Array.from(panels.values()).some(p => p.threadId === scope.threadId),
    run: ({ composer: { scope } }) => {
      if (scope.kind === "thread") for (const p of panels.values()) if (p.threadId === scope.threadId) p.reveal();
    },
  }],
};
