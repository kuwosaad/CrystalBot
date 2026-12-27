import { useEffect, useRef, useState } from "react";
import { RECENT_WINDOW_MS } from "../chat/thread-groups";
import { storageGet, storageSet } from "../interface/ui-shared";

const STORAGE_KEY =
  "bb-plugin-running-threads:recent-visits:v1";

function isFresh(at: unknown, now: number): at is number {
  return typeof at === "number" && Number.isFinite(at) && at <= now && now - at < RECENT_WINDOW_MS;
}

function parseVisits(raw: string | null | undefined, now: number): Map<string, number> {
  if (!raw) return new Map();
  try {
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries)) return new Map();
    return mergeVisits([
      entries.filter((entry): entry is [string, number] =>
        Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" && entry[0].trim() !== ""),
    ], now);
  } catch {
    return new Map();
  }
}

const serialized = (visits: ReadonlyMap<string, number>) =>
  JSON.stringify([...visits].sort(([a], [b]) => a.localeCompare(b)));

function mergeVisits(
  sources: Iterable<Iterable<[string, number]>>,
  now: number,
): Map<string, number> {
  const merged = new Map<string, number>();
  for (const source of sources) {
    for (const [id, at] of source) {
      if (isFresh(at, now)) merged.set(id, Math.max(merged.get(id) ?? 0, at));
    }
  }
  return merged;
}

const sameVisits = (first: ReadonlyMap<string, number>, second: ReadonlyMap<string, number>) =>
  first.size === second.size && [...first].every(([id, at]) => second.get(id) === at);

/** Records route visits without changing BB's read/unread state. */
export function useRecentVisits(activeThreadId: string | null): ReadonlyMap<string, number> {
  const [visits, setVisits] = useState<ReadonlyMap<string, number>>(
    () => parseVisits(storageGet(STORAGE_KEY), Date.now()),
  );
  const visitsRef = useRef(visits);
  const previousActiveId = useRef<string | null | undefined>(undefined);

  function sync(extra: ReadonlyMap<string, number>, now: number, activeId?: string, alwaysSave = false) {
    const sources: Iterable<[string, number]>[] = activeId
      ? [visitsRef.current, extra, [[activeId, now]]]
      : [visitsRef.current, extra];
    const merged = mergeVisits(sources, now);
    if (!sameVisits(visitsRef.current, merged)) {
      visitsRef.current = merged;
      setVisits(merged);
    }
    const nextRaw = serialized(merged);
    if (alwaysSave || storageGet(STORAGE_KEY) !== nextRaw) storageSet(STORAGE_KEY, nextRaw);
  }

  useEffect(() => {
    const raw = storageGet(STORAGE_KEY);
    const currentRaw = serialized(visitsRef.current);
    if (raw !== undefined && raw !== currentRaw) storageSet(STORAGE_KEY, currentRaw);

    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      const now = Date.now();
      sync(parseVisits(event.newValue, now), now);
    };

    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (previousActiveId.current === activeThreadId) return;
    previousActiveId.current = activeThreadId;
    if (activeThreadId === null) return;
    const now = Date.now();
    sync(parseVisits(storageGet(STORAGE_KEY), now), now, activeThreadId, true);
  }, [activeThreadId]);

  return visits;
}
