import { ParentChatPage } from "../team/parent-chat-app";
import { useBotProfiles } from "../bots/bot-profile-app";
import {
  ThreadChat,
  experimental_useSidebarThreads as useSidebarThreads,
  experimental_useRpcQuery as useRpcQuery,
  type ExperimentalThreadHeaderRowProps,
  type PluginNavPanelProps,
  useBbNavigate,
  type PluginAppBuilder,
} from "@get-bb/plugin-sdk/app";
import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChiefHeaderIdentity, RoleHeaderIdentity } from "../bots/bot-header-app";
import { TrialBoundary, useHotzTrial } from "../interface/hotz-trial-app";
import { labelFor } from "../routing/model-labels";
import { ParentBoard } from "../team/parent-board-app";
import { permissionModeLabel } from "../routing/provider-permission";
import { useQuietChiefStyle } from "../chief/quiet-chief-app";
import { subscribeChiefSteps } from "../chief/quiet-chief-store";
import { normalizeBotStepsKey } from "./bot-steps";
import { subscribeBotSteps, useBotSteps, useThreadBot } from "./bot-steps-app";
import { scopedToolVisibilityCss } from "./tool-visibility";
import { takeChiefReturn } from "../bots/role-page-nav";
import { roleSwitchContract } from "../bots/role-switch";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { useSimpleMode } from "../interface/simple-mode-app";
import { teamContract } from "../team/team";
import { MergedDivider, useStyleSheet, useWindowEvent } from "../interface/ui-shared";

/**
 * One view for every chat that switched models, the Chief included. bb ties a
 * thread to its provider, so a switch starts a new thread; this view stitches
 * the parts back together: earlier parts above (read-only, three at a time), a
 * quiet "— now on GPT-6.2 Sol —" divider, then the live chat with its composer,
 * all in one scroll. The Chief lives at /chief with quiet mode;
 * any other bot's linked chat lives at /conversation/<first part>.
 */

/** The bot this view already looked up, so its own composer doesn't ask again. */
export const ThreadBotContext = createContext<{ threadId: string; bot: string | null; loading: boolean } | null>(null);

export const CHIEF_VIEW_PATH = "chief";
export const ROLE_SWITCH_VIEW_PATH = "conversation";
const CHANGED = "hotz:role-conversation-changed";
const EARLIER_SHOWN = 3;
const BOTTOM_THRESHOLD_PX = 40;
const PENDING_DIVIDER_GRACE_MS = 500;
const ANCHOR_HOLD_QUIET_MS = 1000;
const ANCHOR_HOLD_MAX_MS = 4000;
export const CHIEF_LAYOUT_STYLE_ID = "bb-running-threads-chief-layout-css";
const LATEST_BUTTON = 'button[aria-label="Scroll to latest event"]';
const CHIEF_FOOTER = ".chief-document-chat > [data-thread-window] > .sticky";
/** The fade BB paints above Chief's message box. It sits on the footer's layer, over the Latest button. */
const CHIEF_FOOTER_FADE = `${CHIEF_FOOTER} [data-overflow-fade="above"]`;
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", " "]);

/**
 * SDK ThreadChat's `layout="contained"` renders the composer shell without a
 * reading-width cap, so on themes without a custom composer width rule it
 * stretches full-window while the transcript stays ~712px. Using `:where()`
 * keeps specificity low so custom reading-width themes still win cleanly.
 */
export const CHIEF_COMPOSER_ALIGN_CSS = `
:where([data-chief-view]) [data-app-composer] {
  width: 100%;
  max-width: 712px;
  margin-inline: auto;
}
[data-chief-document-viewport] { overflow-y: auto; min-height: 0; flex: 1; }
.chief-document-chat { min-height: 100%; display: flex; flex-direction: column; }
.chief-document-chat > [data-thread-window],
.chief-document-chat > [data-thread-window] > :first-child { flex: 1; }
/* On the left, because the running-bots panel opens on the right, at any height. */
[data-chief-document-latest] { position: absolute; bottom: var(--chief-latest-bottom, 8rem); left: 1rem; z-index: 10; min-height: 44px; min-width: 44px; padding: 0.5rem 0.9rem; border-radius: 999px; background: var(--phone-float, var(--popover)); color: var(--phone-float-ink, var(--foreground)); border: 1px solid var(--phone-float-edge, var(--border)); box-shadow: 0 2px 8px #0003; }
`;

/** True while the merged Chief view is the open route. */
export function onChiefView(): boolean {
  return typeof window !== "undefined" && /\/plugins\/[^/]+\/chief(\/|$)/.test(window.location.pathname);
}

// Native message links use a URL target. Search results carry the
// sequence in the router entry instead. Leave both to BB's own renderer.
export function hasChiefTarget() {
  const state = window.history.state;
  return Boolean(window.location.hash || window.location.search ||
    typeof state?.usr?.searchMessageSeq === "number" || typeof state?.searchMessageSeq === "number");
}

function isEditorOrFooter(target: EventTarget | null) {
  return target instanceof Element && !!target.closest('[data-scroll-footer], [data-app-composer], input, textarea, [contenteditable]:not([contenteditable="false"])');
}

export interface ChiefReadingAnchor {
  rowId: string;
  offset: number;
}

/**
 * Captures the top visible timeline row inside the merged Chief viewport so
 * expanding earlier Chief history keeps that row pinned at the same pixel offset.
 * With messagesOnly it picks a message, which stays on screen when steps are hidden.
 */
export function captureChiefAnchor(root: HTMLElement, messagesOnly = false, includeEarlier = false): ChiefReadingAnchor | null {
  const vp = root.querySelector<HTMLElement>("[data-page-scroll-viewport]");
  if (!vp) return null;
  const bounds = vp.getBoundingClientRect();
  let nextMessage: ChiefReadingAnchor | null = null;
  for (const row of Array.from(vp.querySelectorAll<HTMLElement>("[data-timeline-row-id]"))) {
    if (!includeEarlier && row.closest("[data-earlier-chief-chat]")) continue;
    const rowId = row.dataset.timelineRowId;
    if (!rowId) continue;
    if (messagesOnly && !row.querySelector("[data-message-column]")) continue;
    const rect = row.getBoundingClientRect();
    if (!rect.height) continue;
    // The next message can sit below a screen full of steps; bring it into view once they go.
    if (rect.bottom > bounds.top && rect.top < bounds.bottom) {
      return { rowId, offset: rect.top - bounds.top };
    }
    if (messagesOnly && rect.top >= bounds.bottom && !nextMessage) {
      nextMessage = { rowId, offset: Math.min(rect.top - bounds.top, bounds.height / 2) };
    }
  }
  return nextMessage;
}

/**
 * Holds a captured reading row at its exact pixel offset while newly expanded
 * earlier Chief segments mount and grow above it. Releases automatically once
 * earlier segments settle, on composer submit/send, on BB re-attaching to
 * bottom, or on any deliberate user scroll gesture.
 */
export function attachChiefAnchorHold(root: HTMLElement, anchor: ChiefReadingAnchor): () => void {
  let active = true;
  let scheduled = false;
  let rafId: number | null = null;
  let quietTimer: ReturnType<typeof setTimeout> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;
  const vp = root.querySelector<HTMLElement>("[data-page-scroll-viewport]");
  if (!vp) return () => undefined;

  const isAttached = () => {
    const footer = vp.firstElementChild?.lastElementChild;
    return Boolean(footer?.hasAttribute("data-scroll-footer") && footer.previousElementSibling?.hasAttribute("data-scroll-attached"));
  };
  let wasAttached = isAttached();

  const ac = new AbortController();
  const passive = { passive: true, signal: ac.signal };
  const capture = { capture: true, signal: ac.signal };
  let startTouchY: number | null = null;

  const stop = () => {
    if (!active) return;
    active = false;
    if (rafId !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(rafId);
      rafId = null;
      scheduled = false;
    }
    if (quietTimer !== null) {
      clearTimeout(quietTimer);
      quietTimer = null;
    }
    if (maxTimer !== null) {
      clearTimeout(maxTimer);
      maxTimer = null;
    }
    ac.abort();
    observer?.disconnect();
    resizeObserver?.disconnect();
  };

  const resetQuietTimer = () => {
    if (!active) return;
    if (quietTimer !== null) clearTimeout(quietTimer);
    quietTimer = setTimeout(() => {
      quietTimer = null;
      stop();
    }, ANCHOR_HOLD_QUIET_MS);
  };

  const align = () => {
    if (!active || !root.contains(vp)) return;
    const attached = isAttached();
    if (!attached) {
      wasAttached = false;
    } else if (!wasAttached) {
      stop();
      return;
    }
    const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(anchor.rowId) : anchor.rowId;
    const row = vp.querySelector<HTMLElement>(`[data-timeline-row-id="${escaped}"]`);
    if (!row) return;
    const delta = row.getBoundingClientRect().top - vp.getBoundingClientRect().top - anchor.offset;
    if (Math.abs(delta) > 1) {
      vp.dispatchEvent(new WheelEvent("wheel"));
      vp.scrollTop += delta;
      resetQuietTimer();
    }
  };

  const schedule = () => {
    if (!active || scheduled) return;
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return align();
    scheduled = true;
    rafId = window.requestAnimationFrame(() => {
      scheduled = false;
      rafId = null;
      align();
    });
  };

  vp.addEventListener("wheel", (event) => {
    if (event.deltaY !== 0) stop();
  }, passive);
  vp.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest(LATEST_BUTTON)) return stop();
    if (event.target.closest('[data-scroll-footer] button[type="submit"], [data-scroll-footer] button[aria-label*="send" i]')) return stop();
  }, capture);
  root.addEventListener("submit", () => stop(), capture);
  root.addEventListener("chief-scroll-latest", () => stop(), { signal: ac.signal });
  vp.addEventListener("pointerdown", (event) => {
    if (isEditorOrFooter(event.target)) return;
    if (event.clientX >= vp.getBoundingClientRect().right - 20) stop();
  }, passive);
  vp.addEventListener("touchstart", (event) => {
    startTouchY = event.touches[0]?.clientY ?? null;
  }, passive);
  vp.addEventListener("touchmove", (event) => {
    const currentY = event.touches[0]?.clientY;
    if (!isEditorOrFooter(event.target) && startTouchY !== null && currentY !== undefined && Math.abs(currentY - startTouchY) > 6) stop();
  }, passive);
  window.addEventListener("keydown", (event) => {
    if (isEditorOrFooter(event.target)) {
      if (event.target instanceof Element && root.contains(event.target) && event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        stop();
      }
      return;
    }
    if (event.target instanceof Element && event.target !== document.body && !vp.contains(event.target)) return;
    if (SCROLL_KEYS.has(event.key)) stop();
  }, capture);

  const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
  if (resizeObserver) {
    resizeObserver.observe(vp);
    for (const child of Array.from(vp.children)) resizeObserver.observe(child);
  }
  const observer = typeof MutationObserver !== "undefined"
    ? new MutationObserver((mutations) => {
        if (!active) return;
        const attached = isAttached();
        if (!attached) {
          wasAttached = false;
        } else if (!wasAttached) {
          stop();
          return;
        }
        const touchesEarlier = mutations.some((mutation) =>
          mutation.target instanceof Element && Boolean(mutation.target.closest("[data-earlier-chief-chat], [data-chief-history-stack]"))
          || Array.from(mutation.addedNodes).some((node) => node instanceof Element && Boolean(node.matches("[data-earlier-chief-chat]") || node.querySelector("[data-earlier-chief-chat]")))
        );
        if (touchesEarlier) resetQuietTimer();
        schedule();
      })
    : null;
  observer?.observe(vp, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-scroll-attached"] });

  resetQuietTimer();
  maxTimer = setTimeout(() => {
    maxTimer = null;
    stop();
  }, ANCHOR_HOLD_MAX_MS);
  schedule();
  return stop;
}

function hasVisibleEarlierDivider(viewport: HTMLElement): boolean {
  const viewportRect = viewport.getBoundingClientRect();
  if (viewportRect.height <= 0) return false;
  if (viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= BOTTOM_THRESHOLD_PX) return false;
  for (const divider of Array.from(viewport.querySelectorAll<HTMLElement>('[data-earlier-chief-chat] [data-testid="thread-unread-divider"]'))) {
    const rect = divider.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom > viewportRect.top && rect.top < viewportRect.bottom) return true;
  }
  return false;
}

/**
 * Each embedded timeline shares the outer scroll keeper. Its first unread
 * divider can restore an old position even after another chat has loaded.
 */
export function attachChiefBottomPin(root: HTMLElement, openLatest = false, reading?: ReturnType<typeof takeChiefReturn>): () => void {
  let pinned = true;
  let vp: HTMLElement | null = null;
  let scheduled = false;
  let rafId: number | null = null;
  let detachedVpCleanup: (() => void) | null = null;

  const watchUnread = openLatest || !!reading;
  const dividers = new Set<string>();
  let pendingDividerUntil = 0;
  let sawAttached = false;
  let seeked = false;
  let stableFrames = 0;
  let attempts = 0;
  let earlierWaitFrames = 0;
  const seekFinished = () => stableFrames >= 4 || attempts >= 60;
  let rootObserver: MutationObserver | null = null;
  const release = () => {
    pinned = false;
    openLatest = false;
    pendingDividerUntil = 0;
    reading = undefined;
    if (rafId !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(rafId);
      rafId = null;
      scheduled = false;
    }
    if (watchUnread || vp?.firstElementChild?.lastElementChild?.hasAttribute("data-scroll-footer")) {
      rootObserver?.disconnect();
      detachedVpCleanup?.();
      detachedVpCleanup = null;
    }
  };

  const positionViewport = () => {
    if (!pinned || !vp || !root.contains(vp)) return;
    if (hasChiefTarget()) return release();
    const footer = vp.firstElementChild?.lastElementChild;
    if (footer?.hasAttribute("data-scroll-footer")) {
      const attached = footer.previousElementSibling?.hasAttribute("data-scroll-attached");
      if (!watchUnread) return;
      // An earlier chat can publish unread state after its rows have
      // settled. Reapply the original destination once per new divider.
      for (const divider of Array.from(vp.querySelectorAll('[data-testid="thread-unread-divider"]'))) {
        const id = divider.closest<HTMLElement>("[data-earlier-chief-chat]")?.dataset.earlierChiefChat ?? "current";
        if (dividers.has(id)) continue;
        dividers.add(id);
        if (reading) {
          seeked = false;
          stableFrames = 0;
          attempts = 0;
          earlierWaitFrames = 0;
        } else if (attached) {
          pendingDividerUntil = Date.now() + PENDING_DIVIDER_GRACE_MS;
        } else {
          openLatest = true;
        }
      }
      // After the Back seek ends, following latest supersedes the saved row.
      // Checked after new dividers so a late near-bottom divider can't wipe reading.
      if (reading && seekFinished() && attached) reading = undefined;
      if (reading) {
        if (seekFinished()) return;
        if (root.hasAttribute("data-chain-pending") || vp.scrollHeight <= vp.clientHeight) return;
        const earlier = Array.from(vp.querySelectorAll<HTMLElement>("[data-earlier-chief-chat]"));
        const segment = earlier.find(chat => chat.dataset.earlierChiefChat === reading?.segment);
        if (reading.segment && !segment) return;
        const targetReady = segment ? Boolean(segment.querySelector("[data-timeline-row-id]")) : false;
        if (!targetReady && earlier.some(chat => !chat.querySelector("[data-timeline-row-id]")) && earlierWaitFrames < 30) {
          earlierWaitFrames++;
          schedulePin();
          return;
        }
        const row = (segment ?? vp).querySelector<HTMLElement>(`[data-timeline-row-id="${CSS.escape(reading.row)}"]`);
        const y = vp.getBoundingClientRect().top;
        const delta = row ? row.getBoundingClientRect().top - y - reading.offset : null;
        // A virtualized row may need a seek to mount. Estimate from the
        // segment end, then align only by row identity across remeasurement.
        if (delta !== null && Math.abs(delta) <= 1) {
          stableFrames++;
        } else {
          stableFrames = 0;
          if (delta !== null || !seeked) {
            const distance = segment ? segment.getBoundingClientRect().bottom - y : vp.scrollHeight - vp.scrollTop;
            vp.dispatchEvent(new WheelEvent("wheel"));
            vp.scrollTop += delta ?? distance - reading.distance;
            seeked = true;
          }
        }
        attempts++;
        if (!seekFinished()) schedulePin();
        return;
      }
      const now = Date.now();
      if (attached) {
        sawAttached = true;
        if (!root.hasAttribute("data-chain-pending")) openLatest = false;
      } else {
        const pendingDetach = now < pendingDividerUntil;
        const staleJump = sawAttached && hasVisibleEarlierDivider(vp);
        if (openLatest || pendingDetach || staleJump) {
          const latest = footer.querySelector<HTMLButtonElement>(LATEST_BUTTON);
          if (latest) {
            openLatest = false;
            pendingDividerUntil = 0;
            sawAttached = false;
            const active = document.activeElement;
            latest.click();
            if (active instanceof HTMLElement && isEditorOrFooter(active) && document.activeElement !== active && active.isConnected) {
              active.focus({ preventScroll: true });
            }
          }
        }
      }
      return;
    }
    const target = Math.max(0, vp.scrollHeight - vp.clientHeight);
    if (Math.abs(vp.scrollTop - target) > 1) vp.scrollTop = vp.scrollHeight;
  };

  const schedulePin = () => {
    if (!pinned || scheduled) return;
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return positionViewport();
    scheduled = true;
    rafId = window.requestAnimationFrame(() => {
      scheduled = false;
      rafId = null;
      positionViewport();
    });
  };

  let refreshChildren: (() => void) | undefined;
  const bindViewport = (candidate: HTMLElement) => {
    if (vp === candidate) return;
    detachedVpCleanup?.();

    vp = candidate;

    const ac = new AbortController();
    const passive = { passive: true, signal: ac.signal };
    const capture = { capture: true, signal: ac.signal };
    let startTouchY: number | null = null;

    candidate.addEventListener("click", (event) => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest("[data-chief-show-earlier]")) return release();
      if (reading && event.target.closest(LATEST_BUTTON)) reading = undefined;
    }, capture);
    candidate.addEventListener("wheel", (event) => {
      if (event.deltaY !== 0) release();
    }, passive);
    window.addEventListener("keydown", (event) => {
      if (isEditorOrFooter(event.target)) return;
      if (event.target instanceof Element && event.target !== document.body && !candidate.contains(event.target)) return;
      if (SCROLL_KEYS.has(event.key)) release();
    }, capture);
    candidate.addEventListener("pointerdown", (event) => {
      if (isEditorOrFooter(event.target)) return;
      if ((reading && !seekFinished()) || event.clientX >= candidate.getBoundingClientRect().right - 20) release();
    }, passive);
    candidate.addEventListener("touchstart", (event) => {
      startTouchY = event.touches[0]?.clientY ?? null;
      if (!isEditorOrFooter(event.target) && reading && !seekFinished()) release();
    }, passive);
    candidate.addEventListener("touchmove", (event) => {
      const currentY = event.touches[0]?.clientY;
      if (!isEditorOrFooter(event.target) && startTouchY !== null && currentY !== undefined && Math.abs(currentY - startTouchY) > 6) release();
    }, passive);
    candidate.addEventListener("scroll", () => {
      const dist = candidate.scrollHeight - candidate.scrollTop - candidate.clientHeight;
      if (dist <= BOTTOM_THRESHOLD_PX && !candidate.firstElementChild?.lastElementChild?.hasAttribute("data-scroll-footer")) {
        pinned = true;
      }
    }, passive);

    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedulePin) : null;
    const observeChildren = () => {
      if (!resizeObserver) return;
      resizeObserver.disconnect();
      resizeObserver.observe(candidate);
      for (const child of Array.from(candidate.children)) resizeObserver.observe(child);
    };
    refreshChildren = observeChildren;
    observeChildren();
    schedulePin();

    detachedVpCleanup = () => {
      ac.abort();
      resizeObserver?.disconnect();
      refreshChildren = undefined;
    };
  };

  const findAndBind = () => {
    const found = root.querySelector<HTMLElement>("[data-page-scroll-viewport]");
    if (found) bindViewport(found);
  };

  findAndBind();
  rootObserver =
    typeof MutationObserver !== "undefined"
      ? new MutationObserver(records => {
          if (!pinned) return;
          if (!vp || !root.contains(vp)) findAndBind();
          else if (records.some(r => r.type === "childList" && r.target === vp)) refreshChildren?.();
          schedulePin();
        })
      : null;
  rootObserver?.observe(root, { childList: true, subtree: true, attributeFilter: ["data-chain-pending", "data-scroll-attached"] });

  return () => {
    if (rafId !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(rafId);
    }
    release();
    rootObserver?.disconnect();
    detachedVpCleanup?.();
  };
}

/** Own scrolling for document layout, including a saved row and bottom follow. */
export function attachChiefDocumentScroll(root: HTMLElement, reading: ReturnType<typeof takeChiefReturn>, onDetached: (detached: boolean) => void): () => void {
  const vp = root.querySelector<HTMLElement>("[data-chief-document-viewport]");
  if (!vp) return () => undefined;
  let following = !reading;
  let restoring = !!reading;
  let disposed = false;
  let raf = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let lastLoad = "";
  let lastTop = vp.scrollTop;
  let hold: (() => void) | undefined;
  const ac = new AbortController();
  const nearBottom = () => vp.scrollHeight - vp.scrollTop - vp.clientHeight <= BOTTOM_THRESHOLD_PX;
  const movedTowardHistory = () => vp.scrollTop < Math.min(lastTop, Math.max(0, vp.scrollHeight - vp.clientHeight)) - 0.5;
  const update = () => {
    const composer = vp.querySelector<HTMLElement>('[data-app-composer]');
    if (composer) {
      // Clear the fade by position, not a higher layer, so menus opening from the footer still cover the button.
      const fadeTop = vp.querySelector(CHIEF_FOOTER_FADE)?.getBoundingClientRect().top ?? Infinity;
      const box = composer.closest("[data-sent-message-inline-editor-host]") ?? composer;
      const edge = Math.min(box.getBoundingClientRect().top - 12, fadeTop - 4);
      // Above all, keep the 44px button below BB's header.
      const lowest = Math.max(edge, vp.getBoundingClientRect().top + 48);
      root.style.setProperty('--chief-latest-bottom', `${Math.max(16, root.getBoundingClientRect().bottom - lowest)}px`);
      // Phones give the button its own solid row on top of the footer instead (see the widget's phone styles).
      const footer = vp.querySelector(CHIEF_FOOTER);
      if (footer) {
        const row = Math.max(footer.getBoundingClientRect().top - 4, vp.getBoundingClientRect().top + 48);
        root.style.setProperty('--chief-latest-row', `${Math.max(16, root.getBoundingClientRect().bottom - row)}px`);
      }
    }
    onDetached(!nearBottom());
  };
  const bottom = () => { vp.scrollTop = vp.scrollHeight; lastTop = vp.scrollTop; update(); };
  const endRestore = () => {
    restoring = false;
    if (timer) clearTimeout(timer);
    if (deadline) clearTimeout(deadline);
    timer = deadline = undefined;
  };
  const fallback = () => {
    if (!reading || !restoring || disposed) return;
    const segment = reading.segment ? Array.from(vp.querySelectorAll<HTMLElement>('[data-earlier-chief-chat]')).find(el => el.dataset.earlierChiefChat === reading?.segment) : null;
    const target = segment ? vp.scrollTop + segment.getBoundingClientRect().bottom - vp.getBoundingClientRect().top - reading.distance : vp.scrollHeight - reading.distance;
    vp.scrollTop = Math.max(0, Math.min(vp.scrollHeight - vp.clientHeight, target));
    lastTop = vp.scrollTop;
    endRestore();
    following = nearBottom();
    update();
  };
  if (reading) deadline = setTimeout(fallback, 10000);
  const restore = () => {
    if (!reading || !restoring || disposed) return;
    const segment = reading.segment ? Array.from(vp.querySelectorAll<HTMLElement>('[data-earlier-chief-chat]')).find(el => el.dataset.earlierChiefChat === reading?.segment) : vp;
    if (!segment) return;
    const row = Array.from(segment.querySelectorAll<HTMLElement>('[data-timeline-row-id]')).find(el => el.dataset.timelineRowId === reading?.row && el.getBoundingClientRect().height > 0);
    if (row) {
      vp.scrollTop += row.getBoundingClientRect().top - vp.getBoundingClientRect().top - reading.offset;
      lastTop = vp.scrollTop;
      endRestore();
      update();
      return;
    }
    const button = Array.from(segment.querySelectorAll<HTMLButtonElement>('button')).find(el => el.textContent?.trim() === 'Load older messages' && !el.disabled && (reading?.segment || !el.closest('[data-earlier-chief-chat]')));
    const rows = segment.querySelectorAll<HTMLElement>('[data-timeline-row-id]');
    const page = `${rows.length}:${rows[0]?.dataset.timelineRowId ?? ""}`;
    if (button && !timer && attempts < 20 && page !== lastLoad) {
      attempts++;
      lastLoad = page;
      button.click();
      timer = setTimeout(() => { timer = undefined; restore(); }, 700);
    } else if (attempts >= 20 && !timer) {
      fallback();
    }
  };
  const schedule = () => {
    if (raf || disposed) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (restoring) restore();
      else {
        if (movedTowardHistory()) following = false;
        if (following) bottom(); else update();
      }
    });
  };
  const cancelRestore = () => { if (restoring) { endRestore(); following = nearBottom(); } };
  vp.addEventListener('wheel', e => { if (e.deltaY) cancelRestore(); }, { passive: true, signal: ac.signal });
  vp.addEventListener('touchmove', e => { if (!isEditorOrFooter(e.target)) cancelRestore(); }, { passive: true, signal: ac.signal });
  vp.addEventListener('pointerdown', e => { if (!isEditorOrFooter(e.target) && e.clientX >= vp.getBoundingClientRect().right - 20) cancelRestore(); }, { passive: true, signal: ac.signal });
  window.addEventListener('keydown', e => { if (!isEditorOrFooter(e.target) && SCROLL_KEYS.has(e.key) && (e.target === document.body || vp.contains(e.target as Node))) cancelRestore(); }, { signal: ac.signal });
  vp.addEventListener('scroll', () => {
    if (!restoring && movedTowardHistory()) following = false;
    else if (!restoring && vp.scrollTop > lastTop + 0.5 && nearBottom()) following = true;
    lastTop = vp.scrollTop;
    update();
  }, { passive: true, signal: ac.signal });
  vp.addEventListener('click', e => {
    const button = e.target instanceof Element ? e.target.closest('button') : null;
    if (button?.matches('[data-chief-show-earlier]')) { following = false; return; }
    if (!button || button.textContent?.trim() !== 'Load older messages' || restoring) return;
    following = false;
    const bounds = vp.getBoundingClientRect();
    const row = Array.from(vp.querySelectorAll<HTMLElement>('[data-timeline-row-id]')).find(el => { const r = el.getBoundingClientRect(); return r.height > 0 && r.bottom > bounds.top && r.top < bounds.bottom; });
    if (row?.dataset.timelineRowId) { hold?.(); hold = attachChiefAnchorHold(root, { rowId: row.dataset.timelineRowId, offset: row.getBoundingClientRect().top - bounds.top }); }
  }, { capture: true, signal: ac.signal });
  root.addEventListener('chief-scroll-latest', () => { endRestore(); following = true; hold?.(); bottom(); }, { signal: ac.signal });
  const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
    if (following && !restoring) lastTop = Math.min(lastTop, Math.max(0, vp.scrollHeight - vp.clientHeight));
    schedule();
  });
  const resizeTargets = new Set<Element>();
  const resizable = `[data-timeline-row-list="top-level"], [data-app-composer], ${CHIEF_FOOTER_FADE}`;
  const refreshResizeTargets = () => {
    if (!resize) return;
    const next = new Set<Element>([vp, ...Array.from(vp.querySelectorAll(resizable))]);
    if (vp.firstElementChild) next.add(vp.firstElementChild);
    for (const target of resizeTargets) if (!next.has(target)) { resize.unobserve(target); resizeTargets.delete(target); }
    for (const target of next) if (!resizeTargets.has(target)) { resize.observe(target); resizeTargets.add(target); }
  };
  const containsResizeTarget = (node: Node) => node instanceof Element && (node.matches(resizable) || !!node.querySelector(resizable));
  const observer = new MutationObserver(records => {
    if (records.some(record => record.type === 'childList' && (record.target === vp || [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)].some(containsResizeTarget)))) refreshResizeTargets();
    schedule();
  });
  observer.observe(vp, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-chain-pending'] });
  refreshResizeTargets();
  schedule();
  return () => { disposed = true; endRestore(); ac.abort(); observer.disconnect(); resize?.disconnect(); hold?.(); root.style.removeProperty('--chief-latest-bottom'); root.style.removeProperty('--chief-latest-row'); if (raf) cancelAnimationFrame(raf); };
}

function EmptyChief() {
  const { projects } = useSidebarThreads();
  const project = projects.find((item) => item.isPersonal) ?? projects[0];
  return <ParentChatPage subPath={project?.id ?? ""} />;
}

type Segment = { threadId: string; providerId: string | null; model: string | null; permissionModeChangedTo?: keyof typeof permissionModeLabel };
const NO_SEGMENTS: readonly Segment[] = [];

/**
 * The Chief's linked chat, oldest first. `current` is the Chief working now;
 * `earlier` are its earlier parts. Stable references for callers' memos.
 */
export function useCoordinator() {
  const { data, error } = useSharedNullRpcQuery(teamContract, "coordinatorChain");
  const failed = data === undefined && error != null;
  return useMemo(() => {
    const chain: readonly Segment[] = data ?? NO_SEGMENTS;
    const last = chain.at(-1);
    return { current: last ? { threadId: last.threadId } : null, earlier: chain.slice(0, -1), chain, loaded: data !== undefined, failed };
  }, [data, failed]);
}

/** Shared continuations query that refreshes immediately after a harness switch. */
export function useRoleContinuationsQuery() {
  const query = useSharedNullRpcQuery(roleSwitchContract, "roleContinuations");
  useWindowEvent(CHANGED, () => void query.refetch());
  return query;
}

/**
 * The merged view a chat belongs to: its first part (roleContinuations lists each
 * switched chat's earlier parts oldest first), or null for a chat never switched.
 */
export function conversationRootFor(threadId: string, continuations: Readonly<Record<string, string>>): string | null {
  const latest = continuations[threadId] ?? threadId;
  return Object.keys(continuations).find((id) => continuations[id] === latest) ?? null;
}

/** Opens a chat where it lands: a switched Chief at /chief, another switched chat in its merged view, anything else as a plain chat. */
export function useOpenChat() {
  const navigate = useBbNavigate();
  const { data: continuations } = useRoleContinuationsQuery();
  const { current, earlier } = useCoordinator();
  return useCallback((threadId: string) => {
    // A Chief that never switched models is one plain chat, as before.
    if (earlier.length && threadId === current?.threadId) return navigate.toPluginPanel(CHIEF_VIEW_PATH);
    if (earlier.some((entry) => entry.threadId === threadId)) return navigate.toPluginPanel(CHIEF_VIEW_PATH, { subPath: threadId });
    const rootId = continuations ? conversationRootFor(threadId, continuations) : null;
    if (rootId) navigate.toPluginPanel(ROLE_SWITCH_VIEW_PATH, { subPath: rootId });
    else navigate.toThread(threadId);
  }, [continuations, current?.threadId, earlier, navigate]);
}

function dividerLabel(next: Segment) {
  const label = `Now on ${labelFor(next.providerId, next.model)}`;
  return next.permissionModeChangedTo ? `${label} · Permissions changed to ${permissionModeLabel[next.permissionModeChangedTo]}` : label;
}

/**
 * /chief (the Chief now), /chief/<thread> (the Chief's chain up to an earlier part)
 * and /conversation/<first part> (any other bot's linked chat) share this view.
 */
function ChatView({ subPath, coordinatorPage }: PluginNavPanelProps & { coordinatorPage: boolean }) {
  const coordinator = useCoordinator();
  const { current, loaded: historyLoaded } = coordinator;
  const trial = useHotzTrial();
  const simple = useSimpleMode();
  const navigate = useBbNavigate();
  const [earlierCount, setEarlierCount] = useState<number>(0);
  const viewRef = useRef<HTMLDivElement>(null);
  const anchorHoldCleanup = useRef<(() => void) | null>(null);
  const requested = subPath.split("/")[0];
  const requestedId = /^thr_[A-Za-z0-9_-]+$/.test(requested) ? requested : null;
  const { data: continuations } = useRoleContinuationsQuery();
  const targetId = requestedId ?? current?.threadId;
  // The Chief's own chain usually has the segment. Ask only when it can't: a plain thread link or a stale chain.
  const needsConversation = !!targetId && (!coordinatorPage ||
    ((historyLoaded || coordinator.failed) && !coordinator.chain.some((entry) => entry.threadId === targetId)));
  const conversationQuery = useRpcQuery({
    contract: roleSwitchContract, method: "roleConversation",
    input: { threadId: targetId ?? "thr_none" },
    enabled: needsConversation,
  });
  useWindowEvent(CHANGED, () => { if (needsConversation) void conversationQuery.refetch(); });
  const linked = conversationQuery.data?.segments.some((entry) => entry.threadId === (requestedId ?? current?.threadId)) ? conversationQuery.data : undefined;
  // The Chief's page ends at the requested part; a bot's page always ends at its live chat.
  const lastId = coordinatorPage
    ? requestedId ?? current?.threadId ?? null
    : linked?.segments.at(-1)?.threadId ?? (requestedId && continuations ? continuations[requestedId] ?? null : null);
  const isCoordinator = !!lastId && lastId === current?.threadId;
  const fullChain: readonly Segment[] = coordinatorPage && coordinator.chain.some((entry) => entry.threadId === lastId)
    ? coordinator.chain : linked?.segments ?? NO_SEGMENTS;
  const lastIndex = fullChain.findIndex((entry) => entry.threadId === lastId);
  const chainKnown = lastIndex >= 0;
  const chain: readonly Segment[] = chainKnown ? fullChain.slice(0, lastIndex + 1) : lastId ? [{ threadId: lastId, providerId: null, model: null }] : NO_SEGMENTS;
  const threadBot = useThreadBot(coordinatorPage ? undefined : lastId ?? undefined);
  const botName = coordinatorPage ? "Chief" : threadBot.bot;
  const steps = useBotSteps(botName, { botLoading: !coordinatorPage && threadBot.loading });
  const sharedBot = useMemo(() => coordinatorPage || !lastId ? null : { threadId: lastId, bot: threadBot.bot, loading: threadBot.loading },
    [coordinatorPage, lastId, threadBot.bot, threadBot.loading]);
  const [documentDetached, setDocumentDetached] = useState(false);
  // CrystalBot only. Quiet styling describes the Chief working now, so other pages get none.
  const classic = coordinatorPage && simple.loaded && simple.mode === "simple" && !trial && isCoordinator;
  const quiet = classic && !steps.show;
  const hideNonClassicSteps = !classic && !steps.show && !hasChiefTarget();
  useQuietChiefStyle(classic);
  useStyleSheet("liquid-ui-tool-visibility-scoped", scopedToolVisibilityCss, hideNonClassicSteps);
  const documentLayout = coordinatorPage && simple.loaded && simple.mode === "simple" && isCoordinator && !hasChiefTarget();
  const ready = simple.loaded && (coordinatorPage ? historyLoaded : true);

  // A bot page reached by a later part's id moves to the first part; a Chief chain moves to /chief.
  useEffect(() => {
    if (coordinatorPage || !linked) return;
    if (linked.segments.at(-1)?.threadId === current?.threadId) navigate.toPluginPanel(CHIEF_VIEW_PATH, { replace: true });
    else if (requestedId !== linked.rootId) navigate.toPluginPanel(ROLE_SWITCH_VIEW_PATH, { subPath: linked.rootId, replace: true });
  }, [coordinatorPage, linked?.rootId, linked?.segments.length, current?.threadId, requestedId, navigate]);
  useEffect(() => {
    anchorHoldCleanup.current?.();
    anchorHoldCleanup.current = null;
    if (!ready) return;
    if (!lastId || !viewRef.current) {
      setEarlierCount(0);
      return;
    }
    if (hasChiefTarget()) {
      setEarlierCount(Number.POSITIVE_INFINITY);
      return;
    }
    const reading = takeChiefReturn(lastId);
    setEarlierCount(reading?.segment ? Number.POSITIVE_INFINITY : 0);
    const cleanupPin = documentLayout ? attachChiefDocumentScroll(viewRef.current, reading, setDocumentDetached) : attachChiefBottomPin(viewRef.current, !reading, reading);
    return () => {
      cleanupPin();
      anchorHoldCleanup.current?.();
      anchorHoldCleanup.current = null;
    };
  }, [lastId, documentLayout, ready]);
  // Hold the reading row while "Show steps" changes what is visible.
  useEffect(() => {
    const holdReading = () => {
      const root = viewRef.current;
      // At the latest message bb keeps the bottom in view by itself.
      const vp = root?.querySelector<HTMLElement>("[data-chief-document-viewport]");
      const atBottom = vp ? vp.scrollHeight - vp.scrollTop - vp.clientHeight <= BOTTOM_THRESHOLD_PX : !!root?.querySelector("[data-scroll-attached]");
      const anchor = root && !atBottom && captureChiefAnchor(root, true, true);
      if (!root || !anchor) return;
      anchorHoldCleanup.current?.();
      anchorHoldCleanup.current = attachChiefAnchorHold(root, anchor);
    };
    const botKey = botName ? normalizeBotStepsKey(botName) : null;
    const stopBrowser = subscribeChiefSteps(holdReading);
    const stopBot = subscribeBotSteps((changedKey) => {
      if (!botKey || changedKey === botKey) holdReading();
    });
    return () => {
      stopBrowser();
      stopBot();
    };
  }, [botName]);
  useStyleSheet(CHIEF_LAYOUT_STYLE_ID, CHIEF_COMPOSER_ALIGN_CSS);
  if (!lastId) {
    if (coordinatorPage) return historyLoaded ? <EmptyChief /> : <div className="p-5 text-sm text-muted-foreground">Loading Chief…</div>;
    return <p className="p-5 text-sm text-muted-foreground">{conversationQuery.error ? "Couldn’t load this conversation." : conversationQuery.isLoading ? "Loading conversation…" : "This conversation couldn’t be found."}</p>;
  }
  const earlier = chain.slice(0, -1);
  const currentEntry = chain[chain.length - 1]!;
  const shown = earlierCount <= 0 ? [] : earlierCount >= earlier.length ? earlier : earlier.slice(-earlierCount);
  const offset = earlier.length - shown.length;
  const expandEarlier = () => {
    if (viewRef.current) {
      const anchor = captureChiefAnchor(viewRef.current);
      if (anchor) {
        anchorHoldCleanup.current?.();
        anchorHoldCleanup.current = attachChiefAnchorHold(viewRef.current, anchor);
      }
    }
    // Three more per click, however long the chain.
    setEarlierCount((count) => count + EARLIER_SHOWN);
  };
  const leading = earlier.length ? (
    <div data-chief-history-stack="">
      {offset > 0 && (
        <div className="flex justify-center pt-4">
          <button type="button" data-chief-show-earlier="" onClick={expandEarlier} className="min-h-11 rounded-full px-3 text-xs text-muted-foreground ring-1 ring-border outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring sm:min-h-7">
            Show {offset} earlier
          </button>
        </div>
      )}
      {shown.length === 0 && (
        <MergedDivider label={dividerLabel(currentEntry)} text={dividerLabel(currentEntry).replace(/^Now/, "now")} sizeClass="text-[12px]" dataAttr />
      )}
      {shown.map((entry, index) => {
        const next = chain[offset + index + 1]!;
        return (
          <div key={
            entry.threadId} data-earlier-chief-chat={entry.threadId}>
            <ThreadChat threadId={entry.threadId} variant="timeline" layout="document" />
            <MergedDivider label={dividerLabel(next)} text={dividerLabel(next).replace(/^Now/, "now")} sizeClass="text-[12px]" dataAttr />
          </div>
        );
      })}
    </div>
  ) : undefined;
  return (
    <div ref={viewRef} className="relative flex h-full flex-col" data-chief-view={lastId} data-chat-view={coordinatorPage ? "chief" : "conversation"} data-chief-classic={classic ? "" : undefined} data-chief-quiet={quiet ? "" : undefined} data-liquid-hide-steps={hideNonClassicSteps ? "" : undefined} data-chief-target={hasChiefTarget() ? "" : undefined} data-chain-pending={chainKnown ? undefined : ""}>
      {!trial && (coordinatorPage
        ? <ChiefHeaderIdentity threadId={lastId} hideHelperCount={classic} />
        : <RoleHeaderIdentity threadId={lastId} mergedPanel />)}
      <div className="min-h-0 flex-1" data-chief-document-viewport={documentLayout ? "" : undefined} data-page-scroll-viewport={documentLayout ? "" : undefined}>
        <ThreadBotContext.Provider value={sharedBot}><ThreadChat key={lastId} className={documentLayout ? "chief-document-chat" : undefined} threadId={lastId} variant="full" layout={documentLayout ? "document" : "contained"} leadingContent={trial && coordinatorPage ? <><TrialBoundary><ChiefHeaderIdentity threadId={lastId} nativeChiefTitle /></TrialBoundary>{leading}<TrialBoundary><ParentBoard threadId={lastId} variant="workline" /></TrialBoundary></> : leading} /></ThreadBotContext.Provider>
      </div>
      {documentLayout && documentDetached && <button type="button" data-chief-document-latest="" aria-label="Scroll to latest event" onClick={() => viewRef.current?.dispatchEvent(new Event("chief-scroll-latest"))}>↓ Latest</button>}
    </div>
  );
}

export function ChiefView(props: PluginNavPanelProps) {
  return <ChatView {...props} coordinatorPage />;
}

function ConversationView(props: PluginNavPanelProps) {
  return <ChatView {...props} coordinatorPage={false} />;
}

/**
 * Mounted on every thread's header. A chat that is part of a linked chain lands
 * on the one merged view instead of a raw thread, from notifications, links,
 * cards, the Full sidebar or history: the Chief's chain at /chief, others at
 * /conversation/<first part>.
 */
function ChatRedirect({ threadId }: ExperimentalThreadHeaderRowProps) {
  const navigate = useBbNavigate();
  const { current, chain: chiefChain, loaded } = useCoordinator();
  const { data: continuations } = useRoleContinuationsQuery();
  const inChief = chiefChain.length > 1 && chiefChain.some((entry) => entry.threadId === threadId);
  const knownRoot = continuations ? conversationRootFor(threadId, continuations) : undefined;
  const query = useRpcQuery({ contract: roleSwitchContract, method: "roleConversation", input: { threadId }, enabled: loaded && !inChief && knownRoot === undefined });
  const fallback = query.data?.segments.some((entry) => entry.threadId === threadId) ? query.data : null;
  const rootId = knownRoot ?? fallback?.rootId ?? null;
  useEffect(() => {
    if (!loaded || hasChiefTarget()) return;
    if (inChief) {
      navigate.toPluginPanel(CHIEF_VIEW_PATH, { subPath: threadId === current?.threadId ? "" : threadId, replace: true });
      return;
    }
    if (rootId) navigate.toPluginPanel(ROLE_SWITCH_VIEW_PATH, { subPath: rootId, replace: true });
  }, [loaded, inChief, rootId, threadId, current?.threadId, navigate]);
  return null;
}

function ChiefViewTitle() {
  const { displayName } = useBotProfiles();
  return <span data-chief-panel-title="" className="truncate font-medium">{displayName("Chief")}</span>;
}

export function registerChatView(app: PluginAppBuilder) {
  app.slots.experimental_threadHeaderRow({ id: "chat-redirect", component: ChatRedirect });
  app.slots.navPanel({ id: "role-switch-view", title: "Conversation", icon: "MessageCircle", path: ROLE_SWITCH_VIEW_PATH, component: ConversationView, experimental_hideFromNavigation: true });
  app.slots.navPanel({
    id: "chief-view",
    title: "Chief",
    experimental_headerTitle: ChiefViewTitle,
    icon: "ListTodo",
    path: CHIEF_VIEW_PATH,
    component: ChiefView,
    experimental_hideFromNavigation: true,
  });
}
