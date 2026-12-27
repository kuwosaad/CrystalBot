// BB's virtual timeline also contains messages, pending actions and errors.
// Filter only known activity IDs. Keep unknown rows and interactive content.
function rowKinds(kinds: string[]) {
  return kinds.map(kind => `[data-timeline-row-id*=":${kind}:"]`).join(", ");
}
const activity = rowKinds([
  "command", "tool", "image-view", "file-read", "file-edit", "file-change", "search", "web-search", "web-fetch",
  "delegation", "op:compaction", "op:reasoning", "op:helper", "op:plan", "plan-steps",
]);
const summary = rowKinds(["turn", "work-summary"]) + ', [data-timeline-row-id$=":turn"]';
export const protectedRows = rowKinds([
  "assistant", "user-seed", "provider-input", "approval", "question", "form", "image-generation", "error", "system-error", "sign-in", "auth", "interrupted", "failed", "stopped",
]);
// BB uses a plain monospace badge for command errors and interruptions.
export const protectedContent = [
  '.font-mono:not([data-recovered-command])', '[data-bot-reply]', '[data-reply-root]', '[data-bot-handoff]', '[data-liquid-waiting]',
  "[data-message-column]", "[data-result-card]", "[data-ask]", "[role=alert]", "[role=dialog]", "[data-approval]",
  '[aria-live="assertive"]', "form", "input", "textarea", "select", '[contenteditable="true"]',
  '[class*="destructive"]:not([data-icon="SquareUnlock02"])', '[data-icon*="Alert"]', '[data-icon*="Warning"]',
  '[data-icon="CircleX"]', '[data-icon="CircleQuestion"]', '[data-icon="Lock"]', '[data-icon="Palette"]',
].join(", ");

// Command row IDs contain the item ID but no turn ID. Only use metadata from
// the matching open composer. Never infer a turn from adjacent messages.
type ReadTurns = (signal: AbortSignal) => Promise<Map<string, string>>;
const readers = new Set<(id: string) => string | undefined>();
const activeTurns = new Map<AbortSignal, string>();
function isActive(thread: string, turn: string) {
  for (const id of activeTurns.values()) if (id === thread + ":" + turn) return true;
  return false;
}

function commandReader(threadId: string, read: ReadTurns, signal: AbortSignal) {
  const requested = new Set<string>();
  const turns = new Map<string, string>();
  let pending = false;
  return (id: string) => {
    if (!id.startsWith(threadId + ":command:")) return;
    // IDs arriving mid-read are still eligible when we rescan after it settles.
    if (!pending && !requested.has(id) && !turns.has(id)) {
      requested.add(id);
      pending = true;
      const settle = (result?: Map<string, string>) => {
        pending = false;
        if (signal.aborted) return;
        result?.forEach((turn, key) => turns.set(key, turn));
        document.querySelectorAll(buttonSelector).forEach(markWaiting);
      };
      void read(signal).then(settle, () => settle()); // Unverified errors stay visible.
    }
    return turns.get(id);
  };
}

function hasReplyAfter(row: Element, thread: string, turn: string) {
  const prefix = thread + ":assistant:kind:assistant|turn:" + turn + "|parent:root|";
  // An expanded command's reply is a sibling of its summary.
  const parent = row.parentElement?.closest("[data-timeline-row-id]");
  const anchor = parent?.getAttribute("data-timeline-row-id")?.startsWith(thread + ":" + turn + ":work-summary:") ? parent : row;
  for (let next = anchor.nextElementSibling; next; next = next.nextElementSibling) {
    if (next.getAttribute("data-timeline-row-id")?.startsWith(prefix)) return true;
  }
  return false;
}

// Flat Terminal rows have neither a disclosure nor a button.
const buttonSelector = '[data-timeline-row-id] :is(button, [class~="group/timeline-row"] > div), ' +
  '[data-timeline-row-id*=":command:"] > div > div:first-child:not([class~="group/timeline-row"]):has([data-icon="Terminal"])';
const waiting = "data-liquid-waiting";
// BB puts status first, except for a terminal outcome after "Worked for …".
// A path, command or search term can contain the same words.
export function isProtectedStatus(label: string) {
  return /^(?:waiting for|sign[ -]?in|log[ -]?in|authenticate|reauthorize)\b/i.test(label) ||
    /^(?:(?:turn|background command) |worked for\b.*?\b)?(?:failed|stopped|interrupted)\b/i.test(label);
}

function markWaiting(button: Element) {
  const label = button.textContent?.trim() ?? "";
  const row = button.closest("[data-timeline-row-id]");
  if (!row) return;
  const id = row.getAttribute("data-timeline-row-id")!;
  const badge = button.querySelector(".font-mono");
  const error = badge?.textContent?.trim();
  const timed = /^Worked for\b/i.test(label);
  const summary = id.match(/^([^:]+):([^:]+):(?:turn(?:$|:)|work-summary:)/);
  let continued = false;
  const counted = /^\d+ errors?$/.test(error ?? "");
  if (summary && (timed || counted)) {
    continued = (counted && isActive(summary[1], summary[2])) || hasReplyAfter(row, summary[1], summary[2]);
  } else if (error === "error" && /^Ran\b/.test(label)) {
    const thread = id.split(":")[0];
    for (const lookup of readers) {
      const turn = lookup(id);
      if (turn && (isActive(thread, turn) || hasReplyAfter(row, thread, turn))) continued = true;
    }
  }
  badge?.toggleAttribute("data-recovered-command", continued && !timed);
  button.toggleAttribute(waiting, (timed && !continued) || isProtectedStatus(label));
}

let users = 0;
let observer: MutationObserver | undefined;
export function watchWaitingRequests(
  threadId?: string, read?: ReadTurns, readActive?: (signal: AbortSignal) => Promise<string | undefined>,
) {
  const controller = new AbortController();
  const reader = threadId && read && commandReader(threadId, read, controller.signal);
  if (reader) readers.add(reader);
  if (threadId && readActive) {
    void readActive(controller.signal).then(turn => {
      if (!turn || controller.signal.aborted) return;
      activeTurns.set(controller.signal, threadId + ":" + turn);
      document.querySelectorAll(buttonSelector).forEach(markWaiting);
    }).catch(() => { /* Unknown turns keep their errors. */ });
  }
  document.querySelectorAll(buttonSelector).forEach(markWaiting);
  if (++users === 1) {
    observer = new MutationObserver(records => {
      const changed = new Set<Element>();
      for (const record of records) {
        const target = record.target instanceof Element ? record.target : record.target.parentElement;
        // Virtualization can remove the following reply or reuse its row.
        if (target?.matches('[data-timeline-items], [data-timeline-row-list="top-level"]') || record.type === "attributes") {
          const list = record.type === "attributes" ? target?.parentElement : target;
          if (list) changed.add(list);
        }
        const button = target?.closest(buttonSelector);
        if (button) markWaiting(button);
        record.addedNodes.forEach(node => {
          if (!(node instanceof Element)) return;
          if (node.matches(buttonSelector)) markWaiting(node);
          node.querySelectorAll(buttonSelector).forEach(markWaiting);
        });
      }
      for (const list of changed) list.querySelectorAll(buttonSelector).forEach(markWaiting);
    });
    observer.observe(document.body, { childList: true, characterData: true, subtree: true, attributeFilter: ["data-timeline-row-id"] });
  }
  return () => {
    controller.abort();
    activeTurns.delete(controller.signal);
    if (reader) readers.delete(reader);
    if (--users) {
      if (reader) document.querySelectorAll(buttonSelector).forEach(markWaiting);
      return;
    }
    observer?.disconnect();
    observer = undefined;
    document.querySelectorAll("[data-recovered-command]").forEach(node => node.removeAttribute("data-recovered-command"));
    document.querySelectorAll(`[${waiting}]`).forEach(node => node.removeAttribute(waiting));
  };
}

// ChatControls mounts this sheet only while the filter is on. Removing the
// sheet restores the original BB rows, including their disclosure state.
const hiddenRowSelector = `:is([data-timeline-row-list="top-level"], [data-timeline-row-list="top-level"] > [data-timeline-items]) >
:is(${activity}, :is(${summary}):has(> div > [class~="group/timeline-row"])):not([data-chief-classic] *, [data-chief-target] *):not(:is(${protectedRows})):not(:has(${protectedContent}))`;

export const toolVisibilityCss = `
${hiddenRowSelector} {
  display: none !important;
}
`;

export const scopedToolVisibilityCss = `
[data-liquid-hide-steps] ${hiddenRowSelector} {
  display: none !important;
}
`;
