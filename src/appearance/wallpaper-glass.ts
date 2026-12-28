import { watchLensEffects, type PhotoEffect } from "./glass-contract";
import { lensResolution, loadLens, type Lens } from "./wallpaper-lens";

import { activityCard, bubble, userBubble, composer, sample } from "./wallpaper-style";
export { glassSurfaces } from "./wallpaper-style";

export function wallpaperViewport(root: HTMLElement): HTMLElement | null {
  return root.querySelector("[data-chief-document-viewport]") ?? root.querySelector("[data-thread-window] [data-page-scroll-viewport]");
}

export function wallpaperFooterHost(form: Element | null, viewport: Element | null): Element | null {
  return form?.closest("[data-scroll-footer]")
    ?? (viewport?.hasAttribute("data-chief-document-viewport")
      ? form?.closest(".chief-document-chat > [data-thread-window] > .sticky") ?? form?.closest("[data-app-composer]") ?? null
      : null);
}

export function glassMode(opaque: boolean, frost: boolean, chromium: boolean, gpu: boolean) {
  if (opaque || !frost) return "solid";
  return chromium && gpu ? "lens" : "frost";
}

function presentation(host: HTMLElement) {
  const canvas = document.createElement("canvas");
  canvas.dataset.wallpaperLenses = "";
  canvas.setAttribute("aria-hidden", "true");
  const output = canvas.getContext("bitmaprenderer");
  if (!output) throw Error("Bitmap presentation unavailable");
  host.append(canvas);
  // Host panes can be static, fixed or absolute. Move the presentation layer
  // within its actual containing block rather than changing the host layout.
  function bounds() {
    const target = host.getBoundingClientRect();
    const current = canvas.getBoundingClientRect();
    const dx = target.left - current.left, dy = target.top - current.top;
    if (Math.abs(dx) > .02) canvas.style.left = ((parseFloat(canvas.style.left) || 0) + dx) + "px";
    if (Math.abs(dy) > .02) canvas.style.top = ((parseFloat(canvas.style.top) || 0) + dy) + "px";
    if (current.width !== target.width) canvas.style.width = target.width + "px";
    if (current.height !== target.height) canvas.style.height = target.height + "px";
    return target;
  }
  return { canvas, output, bounds };
}

export function watchWallpaperGlass(root: HTMLElement, source: string, moving = false) {
  return watchLensEffects(root.hasAttribute("data-wallpaper-preview"), enabled => {
    if (!moving) enabled.delete("reflections");
    return attachWallpaperGlass(root, source, enabled);
  });
}

const isSettingsRoot = (root: HTMLElement) =>
  root.matches("[data-agent-peek], [data-crystalbot-settings]") || Boolean(root.querySelector("[data-agent-peek], [data-crystalbot-settings]"));

export function attachWallpaperGlass(root: HTMLElement, source: string, enabled?: Set<PhotoEffect>) {
  if (isSettingsRoot(root) && (!root.closest("[data-app-shell]") || (enabled && !enabled.has("sidebar")))) {
    return () => {};
  }
  const opaque = window.matchMedia?.("(prefers-reduced-transparency: reduce), (forced-colors: active)");
  const touch = window.matchMedia?.("(pointer: coarse)");
  const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const editor = root.hasAttribute("data-wallpaper-preview");
  let stop: (() => void) | undefined;
  const update = () => {
    stop?.();
    stop = undefined;
    if (document.hidden) return;
    const mode = glassMode(
      !!opaque?.matches, !!window.CSS?.supports?.("backdrop-filter", "blur(1px)"),
      /Chrome\//.test(navigator.userAgent), typeof OffscreenCanvas !== "undefined" && typeof WebGL2RenderingContext !== "undefined",
    );
    if (mode !== "lens") return;
    const image = new Image();
    let lens: ReturnType<typeof loadLens> | undefined;
    let detach: (() => void) | undefined;
    const suspend = () => {
      detach?.();
      detach = undefined;
    };
    const release = () => {
      image.onload = null;
      suspend();
      lens?.dispose();
      stop = undefined;
    };
    stop = release;
    image.onload = () => {
      try {
        lens = loadLens(image, suspend, update);
        detach = observeGlass(root, editor, lens, touch, motion, release, enabled);
      } catch { release(); }
    };
    image.src = source;
  };
  update();
  document.addEventListener("visibilitychange", update);
  opaque?.addEventListener("change", update);
  return () => {
    document.removeEventListener("visibilitychange", update);
    opaque?.removeEventListener("change", update);
    stop?.();
  };
}

// Share the chat texture, not its scroll loop. The stationary panel clips the
// refracted card to the roster viewport, even when the list is very long.
function observeSidebar(shell: Element, palette: HTMLElement, lens: ReturnType<typeof loadLens>,
  effects: [number, number, number], touch: MediaQueryList) {
  let surface: ReturnType<typeof presentation> | undefined;
  let flyout: ReturnType<typeof presentation> | undefined;
  let threads: HTMLElement | null = null;
  let frame = 0;
  const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };
  const sizes = new ResizeObserver(schedule);
  const changes = new MutationObserver(schedule);
  changes.observe(shell, { childList: true, attributes: true, attributeFilter: ["data-fl-mode"] });
  changes.observe(palette, { attributes: true, attributeFilter: ["style"] });
  const state = new MutationObserver(records => {
    if (records.some(r => r.attributeName !== "data-state" || (r.target as Element).matches('[data-sidebar="panel"]'))) schedule();
  });
  state.observe(shell, { subtree: true, attributes: true, attributeFilter: ["data-classic-sidebar", "data-sidebar-state", "data-state"] });
  // On phones the whole drawer is the sheet, so scrolling the list never moves it.
  const phone = window.matchMedia?.("(max-width: 767px)");
  const scroll = (event: Event) => {
    if (!phone?.matches && event.target instanceof Element && event.target.matches('[data-sidebar="content"]')) schedule();
  };
  shell.addEventListener("scroll", scroll, true);
  window.addEventListener("resize", schedule);
  schedule();

  // Focus replaces the section's children when switching bots, even if the
  // pinned panel keeps the same size. Ignore our own bitmap insertion.
  const threadChanges = new MutationObserver(records => {
    if (records.some(r => r.type === "attributes" || Array.from(r.addedNodes).some(node =>
      node instanceof Element && node.matches(".fl-rows")))) schedule();
  });
  function clear() {
    surface?.canvas.remove();
    surface = undefined;
    flyout?.canvas.remove();
    flyout = undefined;
  }
  function draw(target: ReturnType<typeof presentation>, card: HTMLElement, content: Element, bleed = 0) {
    const layer = target.bounds();
    if (!layer.width || !layer.height) return;
    const optics = palette.style.getPropertyValue("--wallpaper-optics").trim().split(/\s+/).map(Number);
    optics[3] = 1; // The dark drawer always uses light ink, independent of chat ink.
    const photo = new DOMRect(0, 0, innerWidth, innerHeight);
    const scale = lensResolution(layer.width, layer.height, devicePixelRatio, touch.matches, false);
    const radius = parseFloat(getComputedStyle(card).borderTopLeftRadius);
    const edge = card.getBoundingClientRect();
    // Push the bright rim past a full-bleed sheet, leaving only its glass.
    const rect = new DOMRect(edge.x - bleed, edge.y - bleed, edge.width + bleed * 2, edge.height + bleed * 2);
    target.output.transferFromImageBitmap(lens.draw({ layer, clip: content.getBoundingClientRect(), photo,
      optics, clear: palette.style.getPropertyValue("--wallpaper-clear") === "1",
      boxes: [{ rect, radius, opacity: 1, strength: 0 }], scale, effects, angle: 3.98 }));
  }
  function paint() {
    frame = 0;
    // Focus mounts its thin rail outside the shell. Move the same bitmap
    // destination between rail and drawer; never tint the icons or buttons.
    const docked = shell.getAttribute("data-fl-mode") === "dock";
    const next = docked ? document.getElementById("focus-bot-threads") : null;
    if (threads !== next) {
      threadChanges.disconnect();
      if (threads) sizes.unobserve(threads);
      threads = next;
      if (threads) {
        sizes.observe(threads);
        threadChanges.observe(threads, { childList: true, attributes: true, attributeFilter: ["hidden", "data-pinned"] });
      }
    }
    const card = docked ? document.querySelector<HTMLElement>("#focus-layout > nav")
      : shell.querySelector<HTMLElement>('[data-sidebar="panel"] [data-classic-sidebar]');
    const panel = docked ? card : card?.closest<HTMLElement>('[data-sidebar="panel"]');
    const content = docked ? card : card?.closest('[data-sidebar="content"]');
    if (docked && card) sizes.observe(card); // The fold can finish after the mode changes.
    const rect = card?.getBoundingClientRect();
    // A split view has no unique drawer owner. Leave the CSS frost in place.
    if (!card || !panel || !content || !rect?.width || !rect.height || panel.dataset.state === "closed" ||
        (!docked && !document.documentElement.classList.contains("dark")) ||
        shell.querySelectorAll(":scope > [data-wallpaper-art]").length !== 1) {
      clear();
      return;
    }
    sizes.observe(panel);
    // Opening a row resizes the list, not the phone sheet behind it.
    if (docked || !phone?.matches) {
      sizes.observe(card);
      sizes.observe(content);
    }
    if (surface?.canvas.parentElement !== panel) clear();
    try {
      surface ??= presentation(panel);
      if (phone?.matches && !docked) draw(surface, panel, panel, 32);
      else draw(surface, card, content);
    } catch { clear(); return; } // A missing bitmap target must not disable the chat lens.
    if (!threads || threads.hidden || flyout?.canvas.parentElement !== threads) {
      flyout?.canvas.remove();
      flyout = undefined;
    }
    if (threads && !threads.hidden) {
      try {
        flyout ??= presentation(threads);
        draw(flyout, threads, threads);
      } catch {
        flyout?.canvas.remove();
        flyout = undefined;
      }
    }
  }
  return () => {
    cancelAnimationFrame(frame);
    sizes.disconnect();
    changes.disconnect();
    state.disconnect();
    threadChanges.disconnect();
    shell.removeEventListener("scroll", scroll, true);
    window.removeEventListener("resize", schedule);
    clear();
  };
}

function observeGlass(root: HTMLElement, editor: boolean, lens: ReturnType<typeof loadLens>,
  touch: MediaQueryList, motion: MediaQueryList, fallback: () => void, enabled?: Set<PhotoEffect>) {
  const active = (key: PhotoEffect) => !enabled || enabled.has(key);
  const effects: [number, number, number] = [+active("blur"), +active("edges"), +active("colour")];
  const targets = [
    active("messages") && userBubble,
    active("replies") && bubble,
    active("activity") && activityCard,
    active("results") && bubble + " [data-result-card]",
  ].filter(Boolean).join(",");
  const shell = root.closest("[data-app-shell]");
  // Bot settings share the photo and sidebar, but have no chat lens surfaces.
  if (isSettingsRoot(root) || (!editor && !targets && !active("composer"))) {
    return shell ? observeSidebar(shell, root, lens, effects, touch) : () => {};
  }
  const drawer = editor ? null : root.closest('[data-sidebar="inset"]');
  const palette = editor ? root.closest<HTMLElement>("[data-wallpaper-editor]") ?? root : root;
  let footer: ReturnType<typeof presentation> | undefined;
  let form: HTMLElement | null = null;
  let viewport: HTMLElement | null = null;
  let rows: HTMLElement[] = [];
  let dirty = true, frame = 0, misses = 0, slow = false;
  let lastScroll = 0, angle = 3.98, footerKey = "";
  let recovery = 0;

  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      try { paint(); } catch { fallback(); }
    });
  };
  const resize = new ResizeObserver(schedule);
  const layer = presentation(root);
  const stopSidebar = !editor && shell && active("sidebar")
    ? observeSidebar(shell, palette, lens, effects, touch) : undefined;
  const watched = new Set<Element>();
  function refresh() {
    dirty = false;
    rows = editor || targets ? Array.from(root.querySelectorAll<HTMLElement>(editor ? sample : targets)) : [];
    viewport = wallpaperViewport(root);
    const next = active("composer") ? Array.from(root.querySelectorAll<HTMLElement>(composer)).find(el => el.offsetWidth) ?? null : null;
    if (form !== next) {
      footer?.canvas.remove();
      form = next;
      const host = form?.closest<HTMLElement>("[data-composer-box]");
      footer = host ? presentation(host) : undefined;
      footerKey = "";
    }
    const nextTargets = new Set<Element>([root, ...rows]);
    const timeline = root.querySelector('[data-timeline-row-list="top-level"]');
    if (timeline) nextTargets.add(timeline);
    if (viewport) nextTargets.add(viewport);
    if (form) nextTargets.add(form);
    for (const el of watched) {
      if (!nextTargets.has(el)) {
        resize.unobserve(el);
        watched.delete(el);
      }
    }
    for (const el of nextTargets) {
      if (!watched.has(el)) {
        watched.add(el);
        resize.observe(el);
      }
    }
  }

  function paint() {
    if (dirty) refresh();
    const bounds = layer.bounds();
    if (drawer?.getAnimations().some(a => a.playState === "running" &&
      a instanceof CSSTransition && ["transform", "translate"].includes(a.transitionProperty))) schedule();
    if (!bounds.width || !bounds.height) return;
    const photo = !editor && shell?.hasAttribute("data-wallpaper-shared")
      ? new DOMRect(0, 0, innerWidth, innerHeight) : bounds;
    const optics = palette.style.getPropertyValue("--wallpaper-optics").trim().split(/\s+/).map(Number);
    const clear = palette.style.getPropertyValue("--wallpaper-clear") === "1";
    const scale = lensResolution(bounds.width, bounds.height, devicePixelRatio, touch.matches, slow);
    const area = viewport?.getBoundingClientRect() ?? bounds;
    const footerHost = wallpaperFooterHost(form, viewport);
    const bottom = footerHost?.getBoundingClientRect().top ?? area.bottom;
    const clip = new DOMRect(area.left, area.top, area.width, Math.max(0, Math.min(area.bottom, bottom) - area.top));
    const boxes: Lens[] = [];
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      if (!rect.width || !rect.height || rect.bottom <= clip.top || rect.top >= clip.bottom) continue;
      const radius = parseFloat(getComputedStyle(row).borderTopLeftRadius);
      const column = row.closest("[data-message-column]");
      const opacity = column ? Number(getComputedStyle(column).opacity) : 1;
      // The current rect already includes the column's animated translation.
      if (opacity < 1 && column?.getAnimations().some(a => a.playState === "running")) schedule();
      boxes.push({ rect, radius, opacity, strength: row.matches("div.rounded-md, [data-result-card]") ? .45 : 0 });
    }
    // The footer has its own text shield. Replay the shared material inside it
    // only when the composer moves, resizes or the palette changes.
    if (footer && form) {
      const layer = footer.bounds();
      const rect = form.getBoundingClientRect();
      const key = [layer.x, layer.y, layer.width, layer.height, rect.x, rect.y, rect.width, rect.height,
        photo.x, photo.y, photo.width, photo.height, scale, clear, ...optics].join();
      if (key !== footerKey && layer.width && layer.height && rect.width && rect.height) {
        const radius = parseFloat(getComputedStyle(form).borderTopLeftRadius);
        footer.output.transferFromImageBitmap(lens.draw({ layer, clip: layer, photo, optics, clear,
          boxes: [{ rect, radius, opacity: 1, strength: 1 }], scale, effects, angle: 3.98 }));
        footerKey = key;
      }
    }
    layer.output.transferFromImageBitmap(lens.draw({ layer: bounds, clip, photo, optics, clear, boxes, scale, effects, angle }));
    if (!root.hasAttribute("data-wallpaper-optical")) root.dataset.wallpaperOptical = "";
  }

  const scroll = (event: Event) => {
    if (!viewport || event.target !== viewport) return;
    const now = performance.now(), elapsed = now - lastScroll;
    if (touch.matches) {
      misses = elapsed > 100 ? 0 : Math.max(0, misses + (elapsed > 24 ? 1 : -1));
      slow = misses >= 6 || (slow && misses > 0);
      if (slow) {
        clearTimeout(recovery);
        recovery = window.setTimeout(() => {
          slow = false;
          misses = 0;
          schedule();
        }, 180);
      }
    }
    if (active("reflections") && !motion.matches) angle = 3.98 + .38 * Math.sin(viewport.scrollTop / 185);
    lastScroll = now;
    schedule();
  };

  // Streaming normally replaces text nodes or Markdown fragments. ResizeObserver
  // handles reflow. Only a changed set of glass surfaces needs a selector scan.
  const structure = "[data-timeline-row-id],[data-message-column],[data-sidebar-swipe-selectable],[data-result-card]," +
    "[data-motion],[data-promptbox],[data-composer-box],[data-page-scroll-viewport],[data-wallpaper-sample],.rounded-md";
  const changesRows = (node: Node) => node instanceof Element && (node.matches(structure) || node.querySelector(structure));
  const mutations = new MutationObserver(records => {
    if (!records.some(record => record.type === "attributes" ||
      Array.from(record.addedNodes).some(changesRows) || Array.from(record.removedNodes).some(changesRows))) return;
    dirty = true;
    schedule();
  });
  mutations.observe(root, { childList: true, subtree: true, attributes: true,
    attributeFilter: ["data-motion", "hidden", "data-timeline-row-id"] });
  const paletteChanges = new MutationObserver(schedule);
  if (shell) paletteChanges.observe(shell, { attributes: true, attributeFilter: ["data-wallpaper-shared"] });
  paletteChanges.observe(palette, { attributes: true, attributeFilter: ["style"] });
  if (drawer) {
    paletteChanges.observe(drawer, { attributes: true, attributeFilter: ["class", "style", "data-state", "data-sidebar-state"] });
    drawer.addEventListener("transitionrun", schedule);
    drawer.addEventListener("transitionend", schedule);
    drawer.addEventListener("transitioncancel", schedule);
  }
  const settle = (event: AnimationEvent) => {
    if (event.animationName === "wallpaper-answer-in") schedule();
  };
  root.addEventListener("animationstart", settle);
  root.addEventListener("animationend", settle);
  root.addEventListener("animationcancel", settle);
  root.addEventListener("scroll", scroll, true);
  window.addEventListener("resize", schedule);
  schedule();
  return () => {
    cancelAnimationFrame(frame);
    mutations.disconnect();
    paletteChanges.disconnect();
    resize.disconnect();
    stopSidebar?.();
    root.removeEventListener("animationend", settle);
    root.removeEventListener("scroll", scroll, true);
    clearTimeout(recovery);
    root.removeEventListener("animationstart", settle);
    root.removeEventListener("animationcancel", settle);
    drawer?.removeEventListener("transitionrun", schedule);
    drawer?.removeEventListener("transitionend", schedule);
    drawer?.removeEventListener("transitioncancel", schedule);
    window.removeEventListener("resize", schedule);
    delete root.dataset.wallpaperOptical;
    layer.canvas.remove();
    footer?.canvas.remove();
  };
}
