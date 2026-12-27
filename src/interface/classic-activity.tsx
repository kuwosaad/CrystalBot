import { usePageVisible } from "./ui-shared";
import { ANNOUNCE_INTERVAL_MS, useWorkingStatus, type WorkingAction } from "./working-status";
import { isProtectedStatus, protectedContent } from "../chat/tool-visibility";
import { formatElapsed } from "../activity/running-progress-contract";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";

const TOGGLE = "thread-prompt-banner-child-threads-toggle";
const BODY = "thread-prompt-banner-child-threads-body";

interface NativeHelpers {
  panel: HTMLElement;
  toggle: HTMLButtonElement;
  count: number;
  expanded: boolean;
  needsInput: boolean;
}

function helpersIn(composer: HTMLElement): NativeHelpers | null {
  const matches = composer.querySelectorAll<HTMLButtonElement>(`:scope > div > section > button[id="${TOGGLE}"][aria-controls="${BODY}"]`);
  if (matches.length !== 1) return null;
  const toggle = matches[0];
  const panel = toggle.parentElement;
  const body = toggle.nextElementSibling;
  if (!panel || toggle.disabled || panel.children.length !== 2 || !toggle.querySelector('[data-icon="ChildThread"]') ||
      body?.id !== BODY || !body.matches('section[role="region"]') || body.getAttribute("aria-labelledby") !== TOGGLE) return null;
  const badge = toggle.querySelector(":scope > span:last-child > span:only-child");
  if (!badge || !/^[1-9]\d*$/.test(badge.textContent ?? "")) return null;
  const count = Number(badge.textContent);
  if (!Number.isSafeInteger(count) || !["true", "false"].includes(toggle.ariaExpanded ?? "")) return null;
  return { panel, toggle, count, expanded: toggle.ariaExpanded === "true",
    needsInput: !!toggle.querySelector('[data-icon="CircleQuestion"]') };
}

// Chief's document layout has no scroll-attached wrapper.
const ongoing = ":is([data-scroll-attached], [data-chief-document-viewport] [data-thread-window] > div) > div > div:last-child";
const content = `${ongoing}:not([aria-hidden="true"]) > div > div`;

// BB uses a plain shimmer for work and compaction, and a disclosure for
// reasoning. Both occupy the same slot outside the timeline.
function ongoingIndicator(chat: HTMLElement) {
  const shine = chat.querySelector<HTMLElement>(
    `${content} > span[data-motion="shine"]:first-child, ` +
    `${content} > div:first-child > [class~="group/timeline-row"] > :is(button[aria-expanded], div) span[data-motion="shine"]`,
  );
  const container = shine?.closest<HTMLElement>(content);
  if (!shine || !container || container.parentElement?.parentElement?.style.opacity !== "1" ||
      shine.closest("[data-thread-window]") !== chat || shine.closest("[data-timeline-row-id],[data-earlier-chief-chat]") ||
      shine.children.length || container.matches("[role], [tabindex]") ||
      container.childNodes.length !== (container.lastElementChild?.matches("[data-working-replaced]") ? 2 : 1)) return null;
  return { container, label: shine.textContent?.trim() ?? "" };
}

// IDs repeat across split panes. Bind only the composer whose SDK scope agrees
// with our header. Unknown cards, inline question forms and old chats stay native.
export function readActivity(row: HTMLElement, threadId: string, working: boolean) {
  const pane = row.closest("[data-split-pane-id]");
  const bridges = pane?.querySelectorAll<HTMLElement>("[data-chat-bubbles-bridge]");
  const anchor = bridges?.length === 1 ? bridges[0] : null;
  const composer = anchor?.closest<HTMLElement>("[data-app-composer]");
  const chat = composer?.closest<HTMLElement>("[data-thread-window]");
  if (!chat || !composer || anchor?.dataset.chatBubblesBridge !== threadId) return null;
  const native = working ? ongoingIndicator(chat) : null;
  const keepNative = native && (isProtectedStatus(native.label) || native.container.querySelector(protectedContent));
  const host = working && !keepNative ? composer.querySelector<HTMLElement>("[data-chat-working-host]") : null;
  const status = keepNative ? null : native?.container ?? null;
  return { host, status, helpers: typeof ResizeObserver === "undefined" ? null : helpersIn(composer) };
}

export function useClassicActivity(row: HTMLElement, threadId: string | null, working: boolean) {
  const visible = usePageVisible();
  const [activity, setActivity] = useState<ReturnType<typeof readActivity>>(null);
  useLayoutEffect(() => {
    const pane = row.closest("[data-split-pane-id]");
    if (!visible || !pane || !threadId || typeof MutationObserver === "undefined") {
      setActivity(null);
      return;
    }
    const update = () => {
      const next = readActivity(row, threadId, working);
      setActivity(prev => {
        const a = prev?.helpers, b = next?.helpers;
        return prev?.host === next?.host && prev?.status === next?.status && a?.toggle === b?.toggle && a?.count === b?.count &&
          a?.expanded === b?.expanded && a?.needsInput === b?.needsInput ? prev : next;
      });
    };
    update();
    const observer = new MutationObserver(records => {
      // Ignore streaming message text and draft edits. Observe the disclosure
      // itself, including its transition to hidden even if BB keeps it mounted.
      if (records.some(({ target, attributeName }) => {
        const el = target instanceof Element ? target : target.parentElement;
        if (el && attributeName === "style")
          return el.matches(ongoing);
        return el && !el.closest("[data-timeline-row-list],[data-classic-thinking],[data-follow-up-composer]");
      })) update();
    });
    observer.observe(pane, { childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ["aria-expanded", "aria-hidden", "aria-controls", "aria-labelledby", "id", "data-chat-bubbles-bridge", "disabled", "style", "data-icon", "data-motion"] });
    return () => observer.disconnect();
  }, [row, threadId, working, visible]);
  return activity;
}

export function HelperButton({ helpers, headerRow, moving = true }: { helpers: NativeHelpers; headerRow?: HTMLElement; moving?: boolean }) {
  const { toggle, panel, count, expanded, needsInput } = helpers;
  const ref = useRef<HTMLButtonElement>(null);
  const headerRef = useRef<HTMLElement | null>(headerRow ?? null);
  const focusList = useRef(false);
  const fixedMismatch = useRef(false);
  const lastGeometry = useRef<{ width: number; height: number } | null>(null);
  const [docked, setDocked] = useState(true);
  useLayoutEffect(() => {
    const header = headerRow ?? ref.current?.closest<HTMLElement>('[data-testid="app-page-header-content-row"]') ?? headerRef.current;
    if (header) headerRef.current = header;
    const reset = () => { delete panel.dataset.classicHelpers; };
    if (!header || (window.CSS?.supports && !window.CSS.supports("selector(:has(*))"))) {
      reset();
      setDocked(false);
      return;
    }
    const place = (fromResize = false) => {
      const r = header.getBoundingClientRect();
      const width = Math.min(340, r.width);
      const top = Math.round(r.bottom + 6);
      const prev = lastGeometry.current;
      const geomChanged = !prev || Math.abs(prev.width - r.width) > 1 || Math.abs(prev.height - window.innerHeight) > 1;
      lastGeometry.current = { width: r.width, height: window.innerHeight };
      if (fromResize && geomChanged) fixedMismatch.current = false;
      const activeEl = document.activeElement;
      const editing = activeEl instanceof HTMLElement && Boolean(activeEl.closest('input, textarea, [contenteditable]:not([contenteditable="false"])'));
      if (width < 220 || (!expanded && !editing && top + 112 > window.innerHeight) || !toggle.isConnected) {
        reset();
        setDocked(false);
        return;
      }
      const button = ref.current;
      if (!button) {
        if (!fixedMismatch.current) setDocked(true);
        return;
      }
      const b = button.getBoundingClientRect();
      const pill = button.parentElement!.getBoundingClientRect();
      const centered = pill.left + (pill.width - width) / 2;
      const left = Math.round(Math.max(r.left, Math.min(r.right - width, centered)));
      if (b.width < 42 || b.height < 28 || b.left < 0 || b.right > window.innerWidth || b.top < 0) {
        fixedMismatch.current = true;
        reset();
        setDocked(false);
        return;
      }
      for (const [key, value] of [["top", top], ["left", left], ["width", width]] as const) {
        panel.style.setProperty(`--helpers-${key}`, `${value}px`);
      }
      panel.dataset.classicHelpers = "";
      const actual = panel.getBoundingClientRect();
      if (Math.abs(actual.top - top) > 2 || Math.abs(actual.left - left) > 2) {
        fixedMismatch.current = true;
        reset();
        setDocked(false);
      }
    };
    place();
    const onResize = () => place(true);
    const resize = new ResizeObserver(onResize);
    // Safe-area padding can move the row without resizing it.
    const pane = header.closest("header")?.parentElement;
    for (const target of [header, pane, ref.current, ref.current?.parentElement]) if (target) resize.observe(target);
    window.addEventListener("resize", onResize);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", onResize);
      delete panel.dataset.classicHelpers;
      for (const key of ["top", "left", "width"]) panel.style.removeProperty("--helpers-" + key);
    };
  }, [panel, toggle, expanded, headerRow, docked]);

  useLayoutEffect(() => {
    const button = ref.current;
    if (!button || !docked) return;
    if (!expanded) {
      if (panel.contains(document.activeElement)) button.focus({ preventScroll: true });
      return;
    }
    if (focusList.current) {
      focusList.current = false;
      (panel.querySelector<HTMLElement>(`[id="${BODY}"] a[href], [id="${BODY}"] button`) ?? toggle).focus({ preventScroll: true });
    }
    const close = (event: Event) => {
      if (!panel.hasAttribute("data-classic-helpers") || !toggle.isConnected) return;
      if (event.target instanceof Node && (button.contains(event.target) || panel.contains(event.target))) return;
      toggle.click();
    };
    const escape = (event: KeyboardEvent) => {
      if (!panel.hasAttribute("data-classic-helpers") || event.key !== "Escape" || event.defaultPrevented || !(event.target instanceof Node) ||
        (!panel.contains(event.target) && !button.contains(event.target))) return;
      event.preventDefault();
      event.stopPropagation();
      toggle.click();
      button.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("focusin", close);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("focusin", close);
      document.removeEventListener("keydown", escape, true);
    };
  }, [expanded, panel, toggle, docked]);

  if (!docked) return null;

  return <button ref={ref} type="button" data-classic-helper-count="" data-urgent={needsInput || undefined} data-moving={moving || undefined}
    aria-label={`${count} active ${count === 1 ? "helper" : "helpers"}${needsInput ? ", needs input" : ""}`}
    aria-expanded={expanded} aria-controls={panel.ownerDocument.querySelectorAll(`[id="${BODY}"]`).length === 1 ? BODY : undefined}
    onClick={event => {
      focusList.current = !expanded && event.detail === 0;
      toggle.click();
      if (!panel.hasAttribute("data-classic-helpers")) toggle.focus();
    }}>
    <svg viewBox="0 0 18 16" width="17" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round">
      <circle cx="6" cy="4.6" r="2.9"/><path d="M1 14c0-5.8 10-5.8 10 0M11.6 2q4 2.6 0 5.2M13.6 10.2q3 .9 3 3.8"/>
    </svg>
    {count}
    <svg viewBox="0 0 10 6" width="10" height="6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
  </button>;
}

// A user-uploaded animated image may not have a separate still. Keep its
// first frame without running an animated image in a reduced-motion view.
export function StillAvatar({ src, size, fallback }: { src: string; size: number; fallback?: ReactNode }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas || failedSrc === src) return;
    const image = new Image();
    image.onload = () => {
      const crop = Math.min(image.width, image.height);
      canvas.getContext("2d")?.drawImage(image, (image.width - crop) / 2, (image.height - crop) / 2,
        crop, crop, 0, 0, canvas.width, canvas.height);
    };
    image.onerror = () => setFailedSrc(src);
    image.src = src;
    return () => {
      image.onload = null;
      image.onerror = null;
    };
  }, [src, failedSrc]);
  if (failedSrc === src && fallback) return <>{fallback}</>;
  return <canvas aria-hidden="true" ref={ref} width={size * 2} height={size * 2}
    style={{ width: size, height: size, borderRadius: "50%", flex: "none" }} />;
}

export function Pearl() {
  return <span data-classic-pearl="" aria-hidden="true"><span><i/><i/></span></span>;
}

const SR_ONLY: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  border: 0,
};

function useWorkingAnnouncement(name: string, action: WorkingAction | null): string {
  const [announcement, setAnnouncement] = useState(`${name} is working`);
  const lastAnnouncedAtRef = useRef<number>(Date.now());
  const lastAnnouncedActionRef = useRef<WorkingAction | null>(null);

  useEffect(() => {
    setAnnouncement(`${name} is working`);
    lastAnnouncedAtRef.current = Date.now();
    lastAnnouncedActionRef.current = null;
  }, [name]);

  useEffect(() => {
    if (!action || action === lastAnnouncedActionRef.current) return;
    const wait = ANNOUNCE_INTERVAL_MS - (Date.now() - lastAnnouncedAtRef.current);
    if (wait <= 0) {
      lastAnnouncedAtRef.current = Date.now();
      lastAnnouncedActionRef.current = action;
      setAnnouncement(action);
      return;
    }
    const timer = setTimeout(() => {
      lastAnnouncedAtRef.current = Date.now();
      lastAnnouncedActionRef.current = action;
      setAnnouncement(action);
    }, wait);
    return () => clearTimeout(timer);
  }, [action]);

  return announcement;
}

function LiveWorkingStatus({
  threadId,
  runtimeStatus,
  name,
  moving,
  avatar,
}: {
  threadId: string;
  runtimeStatus?: PluginSidebarThread["runtimeStatus"];
  name: string;
  moving: boolean;
  avatar: ReactNode;
}) {
  const { action, elapsed, dismissed } = useWorkingStatus(threadId, true, runtimeStatus);
  if (dismissed) return null;
  return <WorkingLine name={name} moving={moving} avatar={avatar} action={action} elapsed={elapsed} />;
}

function WorkingLine({
  name,
  where = "",
  moving,
  avatar,
  action,
  elapsed,
}: {
  name: string;
  where?: string;
  moving: boolean;
  avatar: ReactNode;
  action: WorkingAction | null;
  elapsed: string | null;
}) {
  const announcement = useWorkingAnnouncement(name, action);
  return <>
    <span data-classic-thinking="" data-moving={moving || undefined}>
      <span aria-hidden="true">{avatar}</span>
      <span data-working-line="">
        <span data-working-name="">{name} is working{where && <span className="max-md:sr-only">{where}</span>}</span>
        {action && <>
          <span data-working-sep="" aria-hidden="true"> · </span>
          <span data-working-action="">{action}</span>
        </>}
        {elapsed && <>
          <span data-working-sep="" aria-hidden="true"> · </span>
          <span data-working-time="">{elapsed}</span>
        </>}
      </span>
    </span>
    <span data-working-live="" role="status" aria-live="polite" aria-atomic="true" style={SR_ONLY}>
      {announcement}
    </span>
  </>;
}

// Multiple Chief headers can share a composer. Only its first mounted header
// owns both portals, so the marker and announced status always move together.
const workingHeaders = new WeakMap<HTMLElement, Set<() => void>>();

export function Thinking({ target, native, name, moving, avatar, action, elapsed, threadId, runtimeStatus }: {
  target: HTMLElement;
  native?: HTMLElement | null;
  name: string;
  moving: boolean;
  avatar: ReactNode;
  action?: WorkingAction | null;
  elapsed?: string | null;
  threadId?: string | null;
  runtimeStatus?: PluginSidebarThread["runtimeStatus"];
}) {
  const [owned, setOwned] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const headers = workingHeaders.get(target) ?? new Set<() => void>();
    workingHeaders.set(target, headers);
    const claim = () => setOwned(target);
    headers.add(claim);
    setOwned(headers.size === 1 ? target : null);
    return () => {
      headers.delete(claim);
      if (headers.size) headers.values().next().value?.();
      else workingHeaders.delete(target);
    };
  }, [target]);
  if (owned !== target) return null;
  const content = threadId && action === undefined && elapsed === undefined
    ? <LiveWorkingStatus threadId={threadId} runtimeStatus={runtimeStatus} name={name} moving={moving} avatar={avatar} />
    : <WorkingLine name={name} moving={moving} avatar={avatar} action={action ?? null} elapsed={elapsed ?? null} />;
  return <>
    {native && createPortal(<span hidden data-working-replaced="" />, native)}
    {createPortal(content, target)}
  </>;
}

export const ACTIVITY_STYLE = `
@media (pointer:coarse) and (width < 768px) {
  [data-testid="app-page-header-content-row"]:has(.bb-thread-title) {
    & [data-bot-header-pill] > [data-bot-pill-name] { display:none }
    & [data-classic-helper-count] { padding-inline:8px; gap:4px }
    & [data-bot-header-center]:has([data-classic-helper-count]) [data-pill-chevron] { display:none }
    & .bb-thread-title > .truncate {
      display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; white-space:normal; line-height:20px;
    }
  }
}
/* The merged Chief panel repeats its own fixed title next to the pill.
   Keep every actual thread title and every interactive element. */
[data-testid="app-page-header-content-row"]:has(> [data-classic-merged])
  div:not([role],[tabindex]):has(> svg:is([data-icon="ListTodo"],[data-icon="MessageCircle"]):first-child + p:last-child):not(:has(a,button,[tabindex],p > *)) { display:none }
[data-classic-compact]:has(> [data-classic-helper-count]) > [data-bot-header-pill] > :is(span:last-of-type,[data-pill-chevron]) { display:none }
[data-classic-compact]:has(> [data-classic-helper-count]) > [data-bot-header-pill] { justify-content:center; padding-inline:6px }
[data-classic-compact] [data-classic-helper-count] svg:last-child { display:none }
[data-classic-compact] [data-classic-helper-count] { gap:4px; padding:0 7px }

[data-bot-header-center]:has(> [data-classic-helper-count]) {
  display:flex; align-items:stretch; border-radius:999px;
  & > [data-bot-header-pill] { min-width:44px; padding-right:9px; gap:6px; border-radius:999px 0 0 999px }
}
[data-classic-helper-count] {
  -webkit-app-region:no-drag; pointer-events:auto; cursor:pointer; position:relative;
  /* Desktop chrome sets a fixed height on every button. Let the two halves stretch together. */
  height:auto; display:flex; flex:none; min-width:44px; align-items:center; justify-content:center; gap:6px; padding:0 11px;
  border-radius:0 999px 999px 0; font-size:14px; font-variant-numeric:tabular-nums;
  &::before {
    content:""; height:18px; position:absolute; left:0; top:50%; transform:translateY(-50%); width:1px;
    background:linear-gradient(transparent,color-mix(in srgb,currentColor 23%,transparent) 32% 68%,transparent);
  }
  &[data-urgent] { color:var(--foreground); background:color-mix(in srgb,#e99523 24%,transparent) }
  &:is(:hover,[aria-expanded=true]) { background:color-mix(in srgb,currentColor 9%,transparent) }
  &:focus-visible { outline:2px solid var(--ring); outline-offset:-2px }
  &[aria-expanded=true] svg:last-child { transform:rotate(180deg) }
  @media (max-width:370px) {
    gap:4px; padding:0 8px;
    & svg:last-child { display:none }
  }
}
[data-app-composer] > div:has(> section:is([data-classic-helpers],[data-classic-queue-hidden])):has(+ [data-follow-up-composer-anchor]):not(:has(> :not([data-bb-plugin],section:is([data-classic-helpers],[data-classic-queue-hidden])), > [data-bb-plugin] > :not([hidden]))) {
  margin-block-end:0;
}
section[data-classic-helpers] {
  position:fixed; z-index:50; top:var(--helpers-top); left:var(--helpers-left); width:var(--helpers-width);
  max-height:calc(100dvh - var(--helpers-top) - 12px); overflow:auto; overscroll-behavior:contain;
  background:var(--popover); border-radius:16px; box-shadow:0 8px 28px #0003;
  &:has(> #${TOGGLE}[aria-expanded=false]) { visibility:hidden; pointer-events:none }
  /* The pill is the disclosure. Keep the native labelled-by target in the
     DOM and leave detail forms and unpositioned cards entirely native. */
  &:has(> #${TOGGLE}[aria-controls="${BODY}"] [data-icon="ChildThread"]) {
    & > #${TOGGLE},
    & > #${BODY} > div > ul + button[aria-controls="${BODY}"]:has(> svg[data-icon="ChevronUp"]) { display:none }
    & > #${BODY} { border-top:0 }
    & > #${BODY} > div > ul { padding:4px; overscroll-behavior:contain }
  }
  & > #${BODY} ul > li > :is(a,button[data-child-question-row]) {
    min-height:38px; font-size:13px; border-radius:8px; padding-inline:5px;
    &:is(:hover,:focus-visible) { background:var(--accent) }
  }
  @media (pointer:coarse), (max-width:640px) {
    & > #${BODY} ul > li > :is(a,button[data-child-question-row]),
    & > #${TOGGLE} { min-height:44px }
  }
}
${ongoing}:has(> div > div > [data-working-replaced]) { display:none }
[data-classic-thinking] {
  display:flex; align-items:center; gap:10px; padding-inline:10px; max-width:100%; min-width:0;
  color:var(--muted-foreground); font-size:.9375rem; line-height:1.4; min-height:40px; height:40px;
  & > span:first-child { display:inline-flex; flex:none }
  & > [data-working-line] {
    display:flex; align-items:center; flex:1 1 auto; min-width:0; white-space:nowrap; overflow:hidden;
  }
  & [data-working-name] { flex:0 0 auto; max-width:58%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
  & [data-working-sep] { flex:0 0 auto; white-space:pre; opacity:.7 }
  & [data-working-action] {
    flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
  }
  & [data-working-time] { flex:0 0 auto; white-space:nowrap; font-variant-numeric:tabular-nums }
}
[data-classic-pearl] {
  display:inline-grid; place-items:center; position:relative; flex:none; border-radius:50%;
  width:30px; height:30px;
  background:radial-gradient(circle 26px at 34% 18%,#e2e9f3,#8d9fb4 38%,#445461 78%,#273249);
  box-shadow:0 0 15px #75baff4d;
  & > span { display:flex; gap:4.6px; margin-top:2px }
  & i {
    width:6.2px; height:8.5px; border-radius:50%;
    background:radial-gradient(circle at 36% 29%,white 0 1px,transparent 1.4px),
      radial-gradient(circle at 68% 71%,#e0e2ff 0 .45px,transparent .8px),
      radial-gradient(circle at 20% 65%,#45374e,#08090f);
  }
}
[data-bot-header-pill] [data-classic-pearl] { zoom:.8; box-shadow:0 0 0 1px #aac7ea42 }
@media (prefers-reduced-motion:no-preference) {
  [data-classic-helper-count][data-moving] svg:last-child { transition:transform 180ms cubic-bezier(.2,.8,.2,1) }
  [data-classic-thinking][data-moving] [data-classic-pearl] { animation:classic-float 1.6s ease-in-out infinite }
  [data-classic-thinking][data-moving] [data-classic-pearl] > span { animation:classic-glance 3.2s ease-in-out infinite }
  [data-classic-thinking][data-moving] [data-classic-pearl] i { animation:classic-blink 3.2s ease-in-out infinite }
}
@keyframes classic-float { 0%,100%{transform:translateY(1.4px)} 50%{transform:translateY(-1.4px)} }
@keyframes classic-glance {
  0%,100%{transform:translate(-1.65px,.8px)} 5%{transform:translate(-1.52px,.74px)}
  19%{transform:translate(1.53px,.3px)} 50%{transform:translate(1.65px,-.8px)}
  55%{transform:translate(1.52px,-.74px)} 69%{transform:translate(-1.53px,-.3px)}
}
@keyframes classic-blink { 0%,68%,76%,100%{transform:scaleY(1)} 72%{transform:scaleY(.08)} }
`;
