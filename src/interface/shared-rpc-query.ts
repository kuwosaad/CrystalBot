import {
  experimental_useRpcQuery as useRpcQuery,
  type ExperimentalRpcQueryState,
  type PluginRpcContract,
  type PluginRpcResult,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from "react";

interface SharedEntry {
  ownerId: number | null;
  mounted: Set<number>;
  subscribers: Map<number, () => void>;
  seeded: boolean;
  data: unknown;
  error: ExperimentalRpcQueryState<unknown>["error"];
  isLoading: boolean;
  isFetching: boolean;
  refetch: () => Promise<void>;
  version: number;
  /** Someone took over from an earlier owner. */
  handedOver: boolean;
}

const noopRefetch = async () => undefined;
const contractStores = new WeakMap<PluginRpcContract, Map<string, SharedEntry>>();
let nextConsumerId = 1;

function getEntry(contract: PluginRpcContract, method: string): SharedEntry {
  let entries = contractStores.get(contract);
  if (!entries) {
    entries = new Map();
    contractStores.set(contract, entries);
  }
  let entry = entries.get(method);
  if (!entry) {
    entry = {
      ownerId: null,
      mounted: new Set(),
      subscribers: new Map(),
      seeded: false,
      data: undefined,
      error: null,
      isLoading: false,
      isFetching: false,
      refetch: noopRefetch,
      version: 0,
      handedOver: false,
    };
    entries.set(method, entry);
  }
  return entry;
}

function resetEntry(entry: SharedEntry) {
  entry.ownerId = null;
  entry.mounted.clear();
  entry.seeded = false;
  entry.data = undefined;
  entry.error = null;
  entry.isLoading = false;
  entry.isFetching = false;
  entry.refetch = noopRefetch;
  entry.version = 0;
  entry.handedOver = false;
}

function promoteOwner(entry: SharedEntry) {
  entry.handedOver = true;
  for (const [subId, notify] of entry.subscribers) {
    if (entry.mounted.has(subId)) {
      entry.ownerId = subId;
      entry.version++;
      notify();
      return;
    }
  }
  const firstSub = entry.subscribers.entries().next().value as [number, () => void] | undefined;
  if (firstSub) {
    entry.ownerId = firstSub[0];
    entry.version++;
    firstSub[1]();
    return;
  }
  const firstMounted = entry.mounted.values().next().value as number | undefined;
  if (firstMounted !== undefined) {
    entry.ownerId = firstMounted;
    entry.version++;
    return;
  }
  resetEntry(entry);
}

/**
 * Shares one live BB RPC query across all mounted plugin slots for a parameterless
 * (`input: null`) read. The first mounted consumer holds the active `useRpcQuery`
 * subscription (preserving realtime invalidation, reconnect refresh, and optimistic
 * cache updates), while route-scoped consumers read the live snapshot without
 * triggering stale-on-mount HTTP refetches on every thread switch.
 */
export function useSharedNullRpcQuery<
  Contract extends PluginRpcContract,
  Method extends keyof Contract & string,
>(
  contract: Contract,
  method: Method,
  enabled = true,
): ExperimentalRpcQueryState<PluginRpcResult<Contract[Method]>> {
  const entry = getEntry(contract, method);
  const idRef = useRef<number | null>(null);
  if (idRef.current === null) idRef.current = nextConsumerId++;
  const id = idRef.current;

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!enabled) return () => undefined;
      entry.subscribers.set(id, onStoreChange);
      if (entry.ownerId === null || (!entry.mounted.has(entry.ownerId) && !entry.subscribers.has(entry.ownerId))) {
        entry.ownerId = id;
        entry.version++;
        onStoreChange();
      }
      return () => {
        entry.subscribers.delete(id);
        if (entry.subscribers.size === 0 && entry.mounted.size === 0) {
          resetEntry(entry);
          return;
        }
        if (entry.ownerId === id) {
          promoteOwner(entry);
        }
      };
    },
    [entry, id, enabled],
  );

  const getSnapshot = useCallback(
    // A next owner may have seen version 0, so its own answer is another one. Then it draws again, which turns the live query on.
    () => (!enabled ? -1 : (entry.ownerId === null || entry.ownerId === id) ? (entry.handedOver ? -2 : 0) : entry.version),
    [entry, id, enabled],
  );
  useSyncExternalStore(subscribe, getSnapshot, () => 0);

  const isOwner = enabled && (entry.ownerId === null || entry.ownerId === id);
  const query = useRpcQuery({
    contract,
    method,
    input: null as never,
    enabled: isOwner,
  });

  useLayoutEffect(() => {
    if (!enabled) return;
    entry.mounted.add(id);
    if (entry.ownerId === null || !entry.mounted.has(entry.ownerId)) {
      entry.ownerId = id;
    }
    return () => {
      entry.mounted.delete(id);
      if (entry.mounted.size === 0 && entry.subscribers.size === 0) {
        resetEntry(entry);
      } else if (entry.ownerId === id) {
        promoteOwner(entry);
      }
    };
  }, [entry, id, enabled]);

  useLayoutEffect(() => {
    if (!enabled || entry.ownerId !== id) return;
    const firstSeed = !entry.seeded;
    entry.seeded = true;
    const changed =
      entry.data !== query.data ||
      entry.error !== query.error ||
      entry.isLoading !== query.isLoading ||
      entry.isFetching !== query.isFetching;
    entry.data = query.data;
    entry.error = query.error;
    entry.isLoading = query.isLoading;
    entry.isFetching = query.isFetching;
    entry.refetch = query.refetch;
    if (changed && !firstSeed) {
      entry.version++;
      for (const [subId, notify] of entry.subscribers) {
        if (subId !== id) notify();
      }
    }
  }, [enabled, id, entry, query.data, query.error, query.isLoading, query.isFetching, query.refetch]);

  const sharedRefetch = useCallback(() => entry.refetch(), [entry]);

  if (!enabled) {
    return {
      data: undefined,
      error: null,
      isLoading: false,
      isFetching: false,
      refetch: sharedRefetch,
    };
  }

  if (isOwner) {
    return {
      data: query.data,
      error: query.error,
      isLoading: query.isLoading,
      isFetching: query.isFetching,
      refetch: sharedRefetch,
    };
  }

  const data = (entry.data !== undefined ? entry.data : query.data) as PluginRpcResult<Contract[Method]> | undefined;
  return {
    data,
    error: entry.error ?? query.error,
    isLoading: data !== undefined ? false : entry.isLoading,
    isFetching: entry.isFetching,
    refetch: sharedRefetch,
  };
}
