import { defineRpcContract } from "@get-bb/plugin-sdk";
import { useSyncExternalStore } from "react";
import { z } from "zod";

export const MENTIONS_COMPANION = {
  pluginId: "hotz-mentions",
  hostMeta: "hotz-mentions-host",
  absentMeta: "hotz-mentions-absent",
  loadingMeta: "hotz-mentions-loading",
  sharedLoadingMeta: "hotz-companions-loading",
  styleAttr: "data-hotz-mentions-v1",
  pendingAttr: "data-hotz-mentions-pending",
} as const;

export const mentionsCompanionContract = defineRpcContract({
  getMentionsCompanionInstalled: {
    input: z.null(),
    output: z.object({ installed: z.boolean() }).strict(),
    tags: () => ["mentions-companion"],
  },
});

export interface MentionsCompanionState {
  hostMounted: boolean;
  confirmedAbsent: boolean;
  loading: boolean;
  active: boolean;
  pending: boolean;
  rawFlags: string;
  flags: ReadonlySet<string>;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
const SERVER_STATE: MentionsCompanionState = {
  hostMounted: false,
  confirmedAbsent: false,
  loading: false,
  active: false,
  pending: false,
  rawFlags: "",
  flags: EMPTY_SET,
};

const listeners = new Set<() => void>();
let headObserver: MutationObserver | null = null;
let cachedKey = "";
let cachedState: MentionsCompanionState = SERVER_STATE;

function notifyHeadChange() {
  for (const listener of listeners) listener();
}

export function subscribeMentionsHead(listener: () => void): () => void {
  listeners.add(listener);
  if (!headObserver && typeof document !== "undefined" && document.head && typeof MutationObserver !== "undefined") {
    headObserver = new MutationObserver(notifyHeadChange);
    headObserver.observe(document.head, { childList: true, attributes: true, subtree: true });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && headObserver) {
      headObserver.disconnect();
      headObserver = null;
    }
  };
}

export function readMentionsCompanionState(): MentionsCompanionState {
  if (typeof document === "undefined" || !document.head) return SERVER_STATE;
  const head = document.head;
  const hostMounted = head.querySelector(`:scope > meta[name="${MENTIONS_COMPANION.hostMeta}"][content="1"]`) !== null;
  const confirmedAbsent = !hostMounted && head.querySelector(`:scope > meta[name="${MENTIONS_COMPANION.absentMeta}"][content="1"]`) !== null;
  const loading = head.querySelector(`:scope > meta[name="${MENTIONS_COMPANION.loadingMeta}"][content="1"]`) !== null
    || head.querySelector(`:scope > meta[name="${MENTIONS_COMPANION.sharedLoadingMeta}"][content="1"]`) !== null;
  const styleEl = head.querySelector(`:scope > style[${MENTIONS_COMPANION.styleAttr}]`);
  const active = styleEl !== null;
  const pending = !active && head.querySelector(`:scope > style[${MENTIONS_COMPANION.pendingAttr}]`) !== null;
  const rawFlags = active ? (styleEl.getAttribute(MENTIONS_COMPANION.styleAttr) ?? "").trim() : "";
  const key = `${hostMounted ? 1 : 0}:${confirmedAbsent ? 1 : 0}:${loading ? 1 : 0}:${active ? 1 : 0}:${pending ? 1 : 0}:${rawFlags}`;
  if (key === cachedKey) return cachedState;
  const flags = rawFlags ? new Set(rawFlags.split(/\s+/).filter(Boolean)) : EMPTY_SET;
  cachedKey = key;
  cachedState = { hostMounted, confirmedAbsent, loading, active, pending, rawFlags, flags };
  return cachedState;
}

export function isMentionsFeatureOn(state: MentionsCompanionState, flag: string): boolean {
  if (state.active) return state.flags.has(flag);
  // Fail closed while companion status/settings are loading or companion is installed-and-disabled.
  // Allow built-in Team behavior when companion is affirmatively confirmed absent,
  // or in isolated unit tests where no companion host/loading meta was mounted.
  if (state.pending || state.loading || state.hostMounted) return false;
  return state.confirmedAbsent || (!state.hostMounted && !state.loading && !state.pending);
}

export function useMentionsCompanionState(): MentionsCompanionState {
  return useSyncExternalStore(
    subscribeMentionsHead,
    readMentionsCompanionState,
    () => SERVER_STATE,
  );
}
