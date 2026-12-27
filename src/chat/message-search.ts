import { useSdk } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";

export interface MessageMatch {
  threadId: string;
  snippet: string;
}

export type MessageSearchState =
  | { status: "idle"; matches: [] }
  | { status: "searching"; matches: MessageMatch[] }
  | { status: "ready"; matches: MessageMatch[] }
  | { status: "error"; matches: [] };

export const MESSAGE_SEARCH_MIN_LENGTH = 3;
const DEBOUNCE_MS = 300;

/** Trims a match to a short window around its first highlight. */
export function snippetFor(text: string, start = 0, end = start): string {
  const squash = (value: string) => value.replace(/\s+/g, " ").trim();
  if (text.length <= 90) return squash(text);
  const from = Math.max(0, Math.min(start, text.length) - 30);
  const to = Math.min(text.length, Math.max(end, from) + 60);
  return `${from > 0 ? "…" : ""}${squash(text.slice(from, to))}${to < text.length ? "…" : ""}`;
}

/** Full-text search over chat messages, using the same index as BB's quick palette. */
export function useMessageSearch(query: string): MessageSearchState {
  const sdk = useSdk();
  const [state, setState] = useState<MessageSearchState>({ status: "idle", matches: [] });
  const trimmed = query.trim();

  useEffect(() => {
    if (trimmed.length < MESSAGE_SEARCH_MIN_LENGTH) {
      setState({ status: "idle", matches: [] });
      return;
    }
    const controller = new AbortController();
    setState((current) => ({ status: "searching", matches: current.matches }));
    const timer = window.setTimeout(() => {
      sdk.threads.search({ query: trimmed, limitPerGroup: "30", signal: controller.signal })
        .then((response) => {
          if (controller.signal.aborted) return;
          const matches: MessageMatch[] = [];
          for (const result of response.active.results) {
            const message = result.matches.find((match) =>
              match.sourceKind === "user_message" || match.sourceKind === "assistant_message");
            if (!message) continue;
            const range = message.highlightRanges[0];
            matches.push({ threadId: result.thread.id, snippet: snippetFor(message.text, range?.start, range?.end) });
          }
          setState({ status: "ready", matches });
        })
        .catch(() => {
          if (!controller.signal.aborted) setState({ status: "error", matches: [] });
        });
    }, DEBOUNCE_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [sdk, trimmed]);

  return state;
}
