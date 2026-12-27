import { useSdk, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import { usePageVisible } from "./ui-shared";

export type WorkingAction =
  | "Starting up"
  | "Thinking"
  | "Reading files"
  | "Checking memory"
  | "Searching the web"
  | "Editing files"
  | "Running a command"
  | "Asking another bot"
  | "Writing the reply"
  | "Looking things up"
  | "Working on it";

export interface WorkingEvent {
  seq: number;
  type: string;
  createdAt: number;
  data?: unknown;
}

export interface WorkingTurnState {
  lastSeq: number;
  startedAt: number | null;
  turnStarted: boolean;
  ended: boolean;
  activeItems: Map<string, WorkingAction>;
  action: WorkingAction | null;
  /** Most recent non-Thinking item action started in this reduction batch. */
  batchHighlight?: WorkingAction | null;
}

export const ACTION_DWELL_MS = 1000;
export const ANNOUNCE_INTERVAL_MS = 10_000;
export const ELAPSED_SHOW_AFTER_MS = 3000;

export const TRACKED_EVENT_TYPES = [
  "client/turn/requested",
  "client/thread/start",
  "system/thread-provisioning",
  "turn/started",
  "turn/completed",
  "client/turn/rejected",
  "system/thread/interrupted",
  "provider/error",
  "item/started",
  "item/completed",
] as const;

const TERMINAL_EVENT_TYPES = new Set<string>([
  "turn/completed",
  "client/turn/rejected",
  "system/thread/interrupted",
  "provider/error",
]);

const FETCH_TRIGGER_EVENT_TYPES = new Set<string>([
  "client/turn/requested",
  "client/thread/start",
  "system/thread-provisioning",
  "turn/started",
  "item/started",
  "item/completed",
]);

const STARTING_STATUSES = new Set<string>(["pending", "provisioning", "starting"]);
const WORKING_STATUSES = new Set<string>(["active", "pending", "provisioning", "starting"]);

export function isWorkingRuntimeStatus(status: PluginSidebarThread["runtimeStatus"] | string | undefined): boolean {
  return typeof status === "string" && WORKING_STATUSES.has(status);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

const BOT_TOOLS = new Set([
  "invoke_subagent",
  "send_message",
  "subagenthandback",
  "agent",
  "task",
  "swarm",
]);

const READ_TOOLS = new Set([
  "read",
  "read_file",
  "grep",
  "glob",
  "ls",
  "find_by_name",
  "grep_search",
  "list_dir",
]);

const EDIT_TOOLS = new Set([
  "edit",
  "write",
  "multiedit",
  "edit_file",
  "write_file",
]);

const WEB_TOOLS = new Set([
  "websearch",
  "webfetch",
  "search_web",
]);

const COMMAND_TOOLS = new Set([
  "bash",
  "run_command",
]);

const LOOKUP_TOOLS = new Set([
  "bb_call_tool",
  "bb_search_tools",
  "toolsearch",
  "search_tools",
]);

/** Only returns true when live provider fields prove a memory lookup. */
export function isTitanTool(server: string | null, tool: string | null): boolean {
  const s = server?.toLowerCase() ?? "";
  const t = tool?.toLowerCase() ?? "";
  if (s === "titan" || s === "titan-memory" || s.includes("titan-memory")) return true;
  return t.startsWith("titan_") || /^memory_(search|open|recent)$/.test(t);
}

export function classifyItem(item: unknown): WorkingAction {
  const rec = asRecord(item);
  const type = asString(rec?.type);
  if (!rec || !type) return "Working on it";

  switch (type) {
    case "reasoning":
    case "plan":
    case "planSteps":
    case "contextCompaction":
      return "Thinking";
    case "fileRead":
    case "imageView":
    case "search":
      return "Reading files";
    case "fileChange":
      return "Editing files";
    case "webSearch":
    case "webFetch":
      return "Searching the web";
    case "delegation":
      return "Asking another bot";
    case "agentMessage":
      return "Writing the reply";
    case "commandExecution": {
      const command = asString(rec.command);
      const presTitle = asString(asRecord(rec.presentation)?.title);
      const mcpLabel = command?.startsWith("MCP Tool ")
        ? command.slice("MCP Tool ".length).trim()
        : presTitle?.startsWith("MCP Tool ")
          ? presTitle.slice("MCP Tool ".length).trim()
          : null;
      if (mcpLabel !== null) {
        return isTitanTool(null, mcpLabel) ? "Checking memory" : "Looking things up";
      }
      return "Running a command";
    }
    case "toolCall": {
      const server = asString(rec.server) ?? asString(rec.serverName);
      const tool = asString(rec.tool) ?? asString(rec.name) ?? asString(rec.toolName);
      if (isTitanTool(server, tool)) return "Checking memory";
      const lowerTool = tool?.toLowerCase() ?? "";
      if (BOT_TOOLS.has(lowerTool)) return "Asking another bot";
      if (READ_TOOLS.has(lowerTool)) return "Reading files";
      if (EDIT_TOOLS.has(lowerTool)) return "Editing files";
      if (WEB_TOOLS.has(lowerTool)) return "Searching the web";
      if (COMMAND_TOOLS.has(lowerTool)) return "Running a command";
      if (LOOKUP_TOOLS.has(lowerTool) || server !== null) return "Looking things up";
      return "Working on it";
    }
    default:
      return "Working on it";
  }
}

export function emptyWorkingTurnState(): WorkingTurnState {
  return {
    lastSeq: 0,
    startedAt: null,
    turnStarted: false,
    ended: false,
    activeItems: new Map(),
    action: null,
  };
}

export function reduceWorkingEvents(
  events: readonly WorkingEvent[],
  initial: WorkingTurnState = emptyWorkingTurnState(),
): WorkingTurnState {
  const activeItems = new Map(initial.activeItems);
  let { lastSeq, startedAt, turnStarted, ended, action } = initial;
  let batchHighlight: WorkingAction | null = null;

  for (const event of events) {
    if (event.seq <= lastSeq) continue;
    lastSeq = event.seq;

    if (TERMINAL_EVENT_TYPES.has(event.type)) {
      ended = true;
      turnStarted = false;
      activeItems.clear();
      action = null;
      startedAt = null;
      continue;
    }

    switch (event.type) {
      case "client/turn/requested":
      case "client/thread/start":
        if (ended || startedAt === null) {
          startedAt = event.createdAt;
          turnStarted = false;
          ended = false;
          activeItems.clear();
          action = "Starting up";
        } else if (!turnStarted) {
          action = "Starting up";
        }
        break;
      case "system/thread-provisioning":
        if (ended || startedAt === null) {
          startedAt = event.createdAt;
          ended = false;
        }
        if (!turnStarted) action = "Starting up";
        break;
      case "turn/started":
        if (ended || startedAt === null) startedAt = event.createdAt;
        ended = false;
        turnStarted = true;
        activeItems.clear();
        action = "Thinking";
        break;
      case "item/started": {
        const item = asRecord(asRecord(event.data)?.item);
        if (asString(item?.type) === "userMessage") break;
        if (ended || startedAt === null) startedAt = event.createdAt;
        ended = false;
        turnStarted = true;
        const itemAction = classifyItem(item);
        const itemId = asString(item?.id) ?? `seq:${event.seq}`;
        activeItems.set(itemId, itemAction);
        action = itemAction;
        if (itemAction !== "Thinking" && itemAction !== "Starting up") {
          batchHighlight = itemAction;
        }
        break;
      }
      case "item/completed": {
        const item = asRecord(asRecord(event.data)?.item);
        const itemType = asString(item?.type);
        const itemId = asString(item?.id);
        if (itemId) activeItems.delete(itemId);
        if (activeItems.size > 0) {
          let latest: WorkingAction = "Thinking";
          for (const value of activeItems.values()) latest = value;
          action = latest;
        } else if (!ended && turnStarted) {
          action = itemType === "agentMessage" ? "Writing the reply" : "Thinking";
        }
        break;
      }
      case "item/agentMessage/delta":
        if (!ended) action = "Writing the reply";
        break;
      case "item/reasoning/textDelta":
      case "item/reasoning/summaryTextDelta":
      case "item/plan/delta":
        if (!ended) action = "Thinking";
        break;
      default:
        break;
    }
  }

  return { lastSeq, startedAt, turnStarted, ended, activeItems, action, batchHighlight };
}

/** Extract only the current (uncompleted) turn from a newest-first event page. */
export function reduceSnapshotDesc(descEvents: readonly WorkingEvent[]): WorkingTurnState {
  if (!descEvents.length) return emptyWorkingTurnState();
  const latestSeq = descEvents[0].seq;
  const currentTurn: WorkingEvent[] = [];
  for (const event of descEvents) {
    if (TERMINAL_EVENT_TYPES.has(event.type)) break;
    currentTurn.push(event);
  }
  if (!currentTurn.length) {
    return { ...emptyWorkingTurnState(), lastSeq: latestSeq, ended: true };
  }
  currentTurn.reverse();
  const reduced = reduceWorkingEvents(currentTurn);
  return { ...reduced, lastSeq: Math.max(reduced.lastSeq, latestSeq) };
}

export function formatElapsed(elapsedMs: number): string | null {
  const totalSeconds = Math.floor(Math.max(0, elapsedMs) / 1000);
  if (totalSeconds < Math.floor(ELAPSED_SHOW_AFTER_MS / 1000)) return null;
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
}

/**
 * Tracks the current plain-word action and server-anchored elapsed time for one
 * running thread. Uses BB's existing `thread:changed` realtime stream and only
 * fetches structural event deltas when items or turns start/complete. Does zero
 * work when idle or when the browser tab is hidden.
 */
export function useWorkingStatus(
  threadId: string | null | undefined,
  working: boolean,
  runtimeStatus?: PluginSidebarThread["runtimeStatus"],
): { action: WorkingAction | null; elapsed: string | null; dismissed: boolean } {
  const sdk = useSdk();
  const visible = usePageVisible();
  const initialAction: WorkingAction | null = working
    ? runtimeStatus && STARTING_STATUSES.has(runtimeStatus)
      ? "Starting up"
      : null
    : null;

  const [rawAction, setRawAction] = useState<WorkingAction | null>(initialAction);
  const [shownAction, setShownAction] = useState<WorkingAction | null>(initialAction);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [now, setNow] = useState<number>(() => Date.now());

  const turnStateRef = useRef<WorkingTurnState>(emptyWorkingTurnState());
  const shownAtRef = useRef<number>(0);
  const dwellTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shownActionRef = useRef<WorkingAction | null>(initialAction);
  shownActionRef.current = shownAction;

  useEffect(() => () => {
    if (dwellTimerRef.current !== null) {
      clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
  }, []);

  // Reset immediately when idle or thread changes.
  useEffect(() => {
    if (!working || !threadId) {
      turnStateRef.current = emptyWorkingTurnState();
      if (dwellTimerRef.current !== null) {
        clearTimeout(dwellTimerRef.current);
        dwellTimerRef.current = null;
      }
      shownAtRef.current = 0;
      setRawAction(null);
      setShownAction(null);
      setStartedAt(null);
      setDismissed(false);
      return;
    }

    const fallbackStart = Date.now();
    const startAction: WorkingAction | null =
      runtimeStatus && STARTING_STATUSES.has(runtimeStatus) ? "Starting up" : null;
    turnStateRef.current = emptyWorkingTurnState();
    setDismissed(false);
    setStartedAt(fallbackStart);
    setNow(fallbackStart);
    if (startAction) {
      shownAtRef.current = fallbackStart;
      setRawAction(startAction);
      setShownAction(startAction);
    }
  }, [threadId, working]);

  // Reflect starting runtimeStatus before first event arrives.
  useEffect(() => {
    if (!working || !threadId) return;
    if (runtimeStatus && STARTING_STATUSES.has(runtimeStatus) && !turnStateRef.current.turnStarted && !turnStateRef.current.ended) {
      setRawAction(prev => prev ?? "Starting up");
    }
  }, [runtimeStatus, threadId, working]);

  // Dwell smoothing (~1s minimum per action) so rapid tool bursts never flicker.
  useEffect(() => {
    if (!working) return;
    if (dwellTimerRef.current !== null) {
      clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
    if (rawAction === null) {
      setShownAction(null);
      shownAtRef.current = 0;
      return;
    }
    const current = shownActionRef.current;
    if (current === null) {
      shownAtRef.current = Date.now();
      setShownAction(rawAction);
      return;
    }
    if (current === rawAction) return;
    const elapsed = Date.now() - shownAtRef.current;
    if (elapsed >= ACTION_DWELL_MS) {
      shownAtRef.current = Date.now();
      setShownAction(rawAction);
      return;
    }
    dwellTimerRef.current = setTimeout(() => {
      dwellTimerRef.current = null;
      shownAtRef.current = Date.now();
      setShownAction(rawAction);
    }, ACTION_DWELL_MS - elapsed);
    return () => {
      if (dwellTimerRef.current !== null) {
        clearTimeout(dwellTimerRef.current);
        dwellTimerRef.current = null;
      }
    };
  }, [rawAction, working]);

  // Subscribe to BB's realtime thread:changed stream and fetch only structural deltas.
  useEffect(() => {
    if (!working || !visible || !threadId) return;
    const listEvents = sdk?.threads?.events?.list;
    const subscribe = sdk?.subscribe;
    if (typeof listEvents !== "function") return;

    const controller = new AbortController();
    let inFlight = false;
    let queued = false;

    const applyState = (next: WorkingTurnState, immediate = false) => {
      turnStateRef.current = next;
      if (next.ended) {
        if (dwellTimerRef.current !== null) {
          clearTimeout(dwellTimerRef.current);
          dwellTimerRef.current = null;
        }
        setDismissed(true);
        setRawAction(null);
        setShownAction(null);
        setStartedAt(null);
        return;
      }
      setDismissed(false);
      if (next.startedAt !== null) setStartedAt(next.startedAt);
      if (next.action !== null) {
        if (immediate) {
          if (dwellTimerRef.current !== null) {
            clearTimeout(dwellTimerRef.current);
            dwellTimerRef.current = null;
          }
          shownAtRef.current = Date.now();
          setShownAction(next.action);
        }
        setRawAction(next.action);
      }
    };

    const sync = async (initial: boolean) => {
      if (controller.signal.aborted) return;
      if (inFlight) {
        queued = true;
        return;
      }
      inFlight = true;
      try {
        const afterSeq = turnStateRef.current.lastSeq;
        if (initial || afterSeq === 0) {
          const rows = await listEvents({
            threadId,
            order: "desc",
            limit: 100,
            types: [...TRACKED_EVENT_TYPES],
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          let next = reduceSnapshotDesc(rows as readonly WorkingEvent[]);
          // For very long turns (>100 structural events), look up the turn start
          // timestamp once so elapsed time stays accurate after reload.
          if (
            !next.ended &&
            rows.length === 100 &&
            !(rows as readonly WorkingEvent[]).some(
              e => e.type === "client/turn/requested" || TERMINAL_EVENT_TYPES.has(e.type),
            )
          ) {
            const boundaries = await listEvents({
              threadId,
              order: "desc",
              limit: 5,
              types: [
                "client/turn/requested",
                "turn/started",
                "turn/completed",
                "client/turn/rejected",
                "system/thread/interrupted",
                "provider/error",
              ],
              signal: controller.signal,
            });
            if (!controller.signal.aborted) {
              const startState = reduceSnapshotDesc(boundaries as readonly WorkingEvent[]);
              if (startState.startedAt !== null) {
                next = { ...next, startedAt: startState.startedAt };
              }
            }
          }
          if (next.ended && runtimeStatus && STARTING_STATUSES.has(runtimeStatus)) {
            turnStateRef.current = { ...next, ended: false };
            setDismissed(false);
            setRawAction("Starting up");
          } else {
            applyState(next, initial && shownActionRef.current === null);
          }
        } else {
          const rows = await listEvents({
            threadId,
            afterSeq,
            order: "asc",
            limit: 50,
            types: [...TRACKED_EVENT_TYPES],
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;
          if (rows.length) {
            const next = reduceWorkingEvents(rows as readonly WorkingEvent[], turnStateRef.current);
            if (!next.ended && next.action === "Thinking" && next.batchHighlight && shownActionRef.current !== next.batchHighlight) {
              // Fast tool bursts that start and finish in one batch still show
              // calmly for the dwell window before settling back to Thinking.
              turnStateRef.current = next;
              if (next.startedAt !== null) setStartedAt(next.startedAt);
              if (dwellTimerRef.current !== null) {
                clearTimeout(dwellTimerRef.current);
                dwellTimerRef.current = null;
              }
              shownAtRef.current = Date.now();
              shownActionRef.current = next.batchHighlight;
              setShownAction(next.batchHighlight);
              setRawAction("Thinking");
              dwellTimerRef.current = setTimeout(() => {
                dwellTimerRef.current = null;
                shownAtRef.current = Date.now();
                setShownAction("Thinking");
              }, ACTION_DWELL_MS);
            } else {
              applyState(next);
            }
          }
        }
      } catch {
        // Best effort: fall back to the base working line on transient fetch errors.
      } finally {
        inFlight = false;
        if (queued && !controller.signal.aborted) {
          queued = false;
          void sync(false);
        }
      }
    };

    void sync(true);

    let unsubscribe: (() => void) | undefined;
    if (typeof subscribe === "function") {
      try {
        unsubscribe = subscribe({
          event: "thread:changed",
          threadId,
          callback: (msg) => {
            if (controller.signal.aborted) return;
            if (msg.metadata?.hasPendingInteraction) {
              setDismissed(true);
              setRawAction(null);
              setShownAction(null);
              return;
            }
            const status = msg.metadata?.statusChange?.runtime?.displayStatus;
            if (status && !isWorkingRuntimeStatus(status)) {
              applyState({ ...turnStateRef.current, ended: true, action: null, startedAt: null });
              return;
            }
            const types = msg.metadata?.eventTypes;
            if (types?.length) {
              if (types.some(t => TERMINAL_EVENT_TYPES.has(t))) {
                applyState({ ...turnStateRef.current, ended: true, action: null, startedAt: null });
                return;
              }
              if (types.some(t => FETCH_TRIGGER_EVENT_TYPES.has(t))) {
                void sync(false);
                return;
              }
              if (types.includes("item/agentMessage/delta")) {
                setRawAction("Writing the reply");
                return;
              }
              if (
                types.includes("item/reasoning/textDelta") ||
                types.includes("item/reasoning/summaryTextDelta") ||
                types.includes("item/plan/delta")
              ) {
                setRawAction("Thinking");
              }
              return;
            }
            if (msg.changes.includes("events-appended")) {
              void sync(false);
            }
          },
        });
      } catch {
        unsubscribe = undefined;
      }
    }

    return () => {
      controller.abort();
      unsubscribe?.();
    };
  }, [sdk, threadId, working, visible]);

  // 1-second UI tick ONLY while working AND tab is visible.
  useEffect(() => {
    if (!working || !visible || startedAt === null) return;
    setNow(Date.now());
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      const current = Date.now();
      const remainder = Math.max(0, current - startedAt) % 1000;
      const delay = 1000 - remainder;
      timer = setTimeout(() => {
        setNow(Date.now());
        schedule();
      }, delay);
    };
    schedule();
    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, [working, visible, startedAt]);

  if (!working || dismissed) return { action: null, elapsed: null, dismissed: true };
  const elapsed = startedAt !== null ? formatElapsed(now - startedAt) : null;
  return { action: shownAction, elapsed, dismissed: false };
}
