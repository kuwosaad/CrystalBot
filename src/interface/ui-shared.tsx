import { useSdk } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type RefObject } from "react";
import { paletteForAgent } from "../appearance/avatar-motion";
import { agentNameFor, type RoleRecord } from "../team/team";
import { EMPTY_LINEAGE, resolvePlacements, type Lineage, type LineageThread, type Placement } from "../team/team-lineage";

// All visible surfaces share a single browser listener, including large rosters.
const visibilityListeners = new Set<() => void>();
const notifyVisibility = () => visibilityListeners.forEach(update => update());
function subscribeVisibility(update: () => void) {
  if (!visibilityListeners.size) document.addEventListener("visibilitychange", notifyVisibility);
  visibilityListeners.add(update);
  return () => {
    visibilityListeners.delete(update);
    if (!visibilityListeners.size) document.removeEventListener("visibilitychange", notifyVisibility);
  };
}

export const usePageVisible = () => useSyncExternalStore(subscribeVisibility, () => !document.hidden, () => true);

/** Keep a late chunk from attaching effects to a replaced chat or a hidden avatar. */
export function onLoaded<T>(module: Promise<T>, start: (loaded: T) => () => void) {
  let disposed = false;
  let stop: (() => void) | undefined;
  void module.then(loaded => { if (!disposed) stop = start(loaded); })
    .catch(error => console.warn("Optional visual unavailable", error));
  return () => { disposed = true; stop?.(); };
}

const styleRefs = new Map<string, number>();

function retainStyleSheet(id: string, css: string): () => void {
  if (typeof document === "undefined") return () => undefined;
  styleRefs.set(id, (styleRefs.get(id) ?? 0) + 1);
  if (!document.getElementById(id)) {
    const style = document.createElement("style");
    style.id = id;
    style.textContent = css;
    document.head.appendChild(style);
  }
  return () => {
    const next = Math.max(0, (styleRefs.get(id) ?? 1) - 1);
    if (next === 0) {
      styleRefs.delete(id);
      document.getElementById(id)?.remove();
    } else {
      styleRefs.set(id, next);
    }
  };
}

export function useStyleSheet(id: string, css: string, active = true) {
  useEffect(() => (active ? retainStyleSheet(id, css) : undefined), [id, css, active]);
}

export function createExternalStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const set = (next: T) => {
    value = next;
    for (const listener of listeners) listener();
  };
  const get = () => value;
  const use = () => useSyncExternalStore(subscribe, get, get);
  return { get, set, update: (fn: (current: T) => T) => set(fn(value)), subscribe, use };
}

export function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

export function useAsyncAction<E = string | null>(initialError: E) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<E>(initialError);
  const inFlight = useRef(false);
  const run = useCallback(async <R,>(fn: () => Promise<R>, onError?: (cause: unknown) => E): Promise<R | undefined> => {
    if (inFlight.current) return undefined;
    inFlight.current = true;
    setBusy(true);
    setError(initialError);
    try {
      return await fn();
    } catch (cause) {
      if (onError) setError(onError(cause));
      return undefined;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [initialError]);
  return { busy, error, setError, run };
}

export function useWindowEvent(eventName: string, handler: () => void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const listener = () => ref.current();
    window.addEventListener(eventName, listener);
    return () => window.removeEventListener(eventName, listener);
  }, [eventName]);
}

export function plainClick(event: MouseEvent<HTMLAnchorElement>, open: () => void) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  open();
}

export function storageGet(key: string): string | null | undefined {
  try { return window.localStorage.getItem(key); } catch { return undefined; }
}

export function storageSet(key: string, value: string): void {
  try { window.localStorage.setItem(key, value); } catch {}
}

export function resolveTeamPlacements(args: {
  threads: readonly LineageThread[];
  chiefThreadId: string | null;
  teamNames: Readonly<Record<string, string>>;
  roleNames: readonly string[];
  lineage?: Lineage;
}): Map<string, Placement> {
  const lineage = args.lineage ?? EMPTY_LINEAGE;
  return resolvePlacements({
    threads: args.threads,
    teamNames: args.teamNames,
    roleFor: (stored) => agentNameFor(stored, args.roleNames),
    chiefThreadId: args.chiefThreadId,
    edges: lineage.edges,
    optedOut: new Set(lineage.optedOut),
  });
}

function findRoleByName<T extends Pick<RoleRecord, "name">>(roles: readonly T[], name: string): T | undefined {
  const lower = name.toLocaleLowerCase();
  return roles.find((role) => role.name.toLocaleLowerCase() === lower);
}

export function useHoverPress() {
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  return {
    hovered,
    pressed,
    bind: {
      onPointerEnter: (event: { pointerType?: string }) => {
        if (!event.pointerType || event.pointerType === "mouse") setHovered(true);
      },
      onPointerLeave: () => { setHovered(false); setPressed(false); },
      onPointerDown: (event: { button?: number; pointerType?: string }) => {
        if (event.pointerType !== "mouse" || event.button === undefined || event.button === 0) setPressed(true);
      },
      onPointerUp: () => setPressed(false),
      onPointerCancel: () => setPressed(false),
    },
  };
}

export function useSlashShortcut(inputRef: RefObject<HTMLInputElement | null>, disabled = false, requireVisible = false, skipDialog = false) {
  useEffect(() => {
    if (disabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (skipDialog
        ? target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select, dialog, [role=dialog]"))
        : isTypingTarget(target)) return;
      const input = inputRef.current;
      if (!input || (requireVisible && !input.getClientRects().length)) return;
      event.preventDefault();
      input.focus();
      input.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inputRef, disabled, requireVisible, skipDialog]);
}

export function MergedDivider({ label, text = label, dataAttr, sizeClass = "text-xs" }: { label: string; text?: string; dataAttr?: boolean; sizeClass?: string }) {
  return (
    <div role="separator" aria-label={label} data-chief-divider={dataAttr ? "" : undefined} className={`mx-auto my-6 flex w-full max-w-[680px] items-center gap-3 px-5 ${sizeClass} text-muted-foreground`}>
      <span className="h-px min-w-4 flex-1 bg-border" />
      <span className="min-w-0 text-center">{text}</span>
      <span className="h-px min-w-4 flex-1 bg-border" />
    </div>
  );
}

export function useDialogModal(
  dialogRef: RefObject<HTMLDialogElement | null>,
  initialFocusRef: RefObject<HTMLElement | null>,
  options?: { restoreFocus?: boolean; onCleanup?: () => void },
) {
  const cleanupRef = useRef(options?.onCleanup);
  cleanupRef.current = options?.onCleanup;
  useEffect(() => {
    const element = dialogRef.current;
    const previous = options?.restoreFocus ? document.activeElement : null;
    if (element?.showModal) element.showModal();
    else element?.setAttribute("open", "");
    initialFocusRef.current?.focus();
    return () => {
      cleanupRef.current?.();
      if (element?.open) element.close?.();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [dialogRef, initialFocusRef, options?.restoreFocus]);
}

export function resolveThreadBot<R extends Pick<RoleRecord, "name" | "color">>(args: {
  threadId: string | null;
  threads: readonly LineageThread[];
  chiefThreadId: string | null;
  chiefColor?: string | null;
  teamNames: Readonly<Record<string, string>>;
  roles: readonly R[];
  lineage?: Lineage;
  forceChief?: boolean;
}):
  | { kind: "chief"; color: string | null; hasCustomColor: boolean; tintHex: string }
  | { kind: "agent"; name: string; role: R | undefined; tintHex: string }
  | null {
  const makeChief = () => {
    const hasCustomColor = Boolean(args.chiefColor && args.chiefColor.trim());
    const palette = paletteForAgent("Chief", true, args.chiefColor);
    return { kind: "chief" as const, color: args.chiefColor ?? null, hasCustomColor, tintHex: hasCustomColor ? palette.mid : "#71717a" };
  };
  if (args.forceChief || (args.threadId && args.chiefThreadId && args.threadId === args.chiefThreadId)) return makeChief();
  if (!args.threadId) return null;
  const placements = resolveTeamPlacements({
    threads: args.threads,
    chiefThreadId: args.chiefThreadId,
    teamNames: args.teamNames,
    roleNames: args.roles.map((role) => role.name),
    lineage: args.lineage,
  });
  const placement = placements.get(args.threadId);
  if (placement?.kind === "chief") return makeChief();
  if (placement?.kind === "agent") {
    const role = findRoleByName(args.roles, placement.agent);
    return { kind: "agent", name: placement.agent, role, tintHex: paletteForAgent(placement.agent, false, role?.color).mid };
  }
  return null;
}

const globalInFlightInteractions = new Set<string>();

export function useInteractionResolver(threadId: string, interactionId: string) {
  const sdk = useSdk();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  type Resolution = Parameters<typeof sdk.threads.interactions.resolve>[0]["resolution"];
  const resolve = useCallback(async (resolution: Resolution, onSuccess?: () => void, onFailure?: () => void) => {
    const key =
      `${threadId}/${interactionId}`;
    if (globalInFlightInteractions.has(key)) return false;
    globalInFlightInteractions.add(key);
    setBusy(true);
    setError(false);
    try {
      await sdk.threads.interactions.resolve({ threadId, interactionId, resolution });
      onSuccess?.();
      return true;
    } catch {
      setError(true);
      onFailure?.();
      return false;
    } finally {
      globalInFlightInteractions.delete(key);
      setBusy(false);
    }
  }, [sdk, threadId, interactionId]);
  return { busy, error, resolve };
}

export async function fetchBoundedChunks(url: string, maxBytes: number, signal: AbortSignal): Promise<Uint8Array[]> {
  const response = await fetch(url, { credentials: "omit", signal, referrerPolicy: "no-referrer" });
  const reader = response.body?.getReader();
  if (!response.ok || !reader) throw new Error("Preview unavailable");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) throw new Error("Preview is too large");
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return chunks;
}

/** The drawn part of an on/off switch. The button around it carries the role, the label and the state. */
export function SwitchTrack({ on, animate }: { on: boolean; animate: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`relative inline-flex h-[26px] w-[44px] shrink-0 items-center rounded-full border forced-colors:border-[ButtonText] ${
        on ? "border-foreground bg-foreground" : "border-border bg-muted"
      } ${animate ? "transition-colors duration-150 motion-reduce:transition-none" : ""}`}
    >
      <span
        className={`pointer-events-none block size-5 rounded-full shadow-sm forced-colors:bg-[ButtonText] ${
          on ? "translate-x-[20px] bg-background" : "translate-x-[2px] bg-foreground/70"
        } ${animate ? "transition-transform duration-150 motion-reduce:transition-none" : ""}`}
      />
    </span>
  );
}
