import { useCallback, useEffect, useState } from "react";
import { storageGet, storageSet } from "./ui-shared";

const STORAGE_KEY =
  "bb-plugin-running-threads-plus:ui:v1";

export interface UiState {
  mode: "activity" | "browse";
  /** Browse folders the user opened. */
  openFolders: string[];
  /** `folderKey|bucket` entries whose open state differs from the default. */
  toggledBuckets: string[];
  /** Root chats whose helper list is fully expanded. */
  openHelpers: string[];
  /** Root chats whose helpers are fully hidden, busy ones included. */
  closedHelpers: string[];
}

const defaults: UiState = { mode: "activity", openFolders: [], toggledBuckets: [], openHelpers: [], closedHelpers: [] };

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 500) : [];

export function parseUiState(raw: string | null): UiState {
  if (!raw) return defaults;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return defaults;
    const record = value as Record<string, unknown>;
    return {
      mode: record.mode === "browse" ? "browse" : "activity",
      openFolders: strings(record.openFolders),
      toggledBuckets: strings(record.toggledBuckets),
      openHelpers: strings(record.openHelpers),
      closedHelpers: strings(record.closedHelpers),
    };
  } catch {
    return defaults;
  }
}

/** Sidebar view, open folders, and expanded groups survive reloads in this browser. */
export function useUiState() {
  const [state, setState] = useState<UiState>(() => parseUiState(storageGet(STORAGE_KEY) ?? null));

  useEffect(() => {
    storageSet(STORAGE_KEY, JSON.stringify(state));
  }, [state]);

  const toggle = useCallback((field: "openFolders" | "toggledBuckets", key: string) => {
    setState((current) => {
      const list = current[field];
      return { ...current, [field]: list.includes(key) ? list.filter((item) => item !== key) : [...list, key] };
    });
  }, []);
  /** Show every helper under a chat, or hide them all; each root is in at most one list. */
  const setHelpers = useCallback((rootId: string, shown: "all" | "none") => {
    setState((current) => {
      const openHelpers = current.openHelpers.filter((id) => id !== rootId);
      const closedHelpers = current.closedHelpers.filter((id) => id !== rootId);
      (shown === "all" ? openHelpers : closedHelpers).push(rootId);
      return { ...current, openHelpers, closedHelpers };
    });
  }, []);
  const setMode = useCallback((mode: UiState["mode"]) => setState((current) => ({ ...current, mode })), []);

  return { state, toggle, setHelpers, setMode };
}
