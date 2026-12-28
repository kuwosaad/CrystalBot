// A style in <head> exists only for the companion's active generation.
// No photo, bot identity or preference store crosses this boundary.
const marker = "data-hotz-glass-v1";
const paused = 'meta[name="hotz-glass-host"][content="0"]';
export const glassEnabled = (key: string) => `:where(:not(:has(> head > ${paused}))):has(> head > style[${marker}~="${key}"])`;
// Older Focus companions key their own dock paint directly off the companion's
// style marker. Its lifetime belongs to that plugin, so supply the solid paint
// through the shared host flag instead of removing or editing its style node.
const legacyFocus = `html:has(> head > ${paused}):has(> head > style[${marker}~="sidebar"])`;
export const pausedFocusGlass = `
@media (forced-colors:none) {
  ${legacyFocus} :is(#focus-layout nav,#focus-layout section,[data-fl-controls]) {
    background:var(--sidebar,var(--background));
    color:var(--sidebar-foreground,var(--foreground));
    backdrop-filter:none;
    box-shadow:inset 0 0 0 1px var(--sidebar-border,var(--border));
  }
  ${legacyFocus} [data-sidebar-collapse-slot] > [data-focus-switch]::before {
    backdrop-filter:none;
  }
  ${legacyFocus} [data-fl-mode] [data-sidebar=panel] {
    box-shadow:none;
  }
}
`;
export type PhotoEffect = "sidebar" | "messages" | "replies" | "activity" | "results" | "composer" | "sample" | "reflections" | "blur" | "edges" | "colour";

export function watchLensEffects(editor: boolean, start: (enabled: Set<PhotoEffect>) => () => void) {
  let previous = "";
  let stop: (() => void) | undefined;
  function sync() {
    const flags = document.head.querySelector(paused) ? []
      : document.head.querySelector(`:scope > style[${marker}]`)?.getAttribute(marker)?.split(" ") ?? [];
    const targets: PhotoEffect[] = editor ? ["sample"] : ["messages", "replies", "activity", "results", "composer"];
    const active = targets.filter(key => flags.includes(key) && (key !== "results" || flags.includes("replies")));
    if (!editor && flags.includes("drawer") && flags.includes("sidebar")) active.push("sidebar");
    if (active.length) {
      for (const effect of ["blur", "edges", "colour"] as const) {
        if (flags.includes(effect)) active.push(effect);
      }
      if (!editor && flags.includes("edges") && flags.includes("reflections")) active.push("reflections");
    }
    const next = flags.includes("lens") ? active.join(" ") : "";
    if (previous === next) return;
    previous = next;
    stop?.();
    stop = next ? start(new Set(active)) : undefined;
  }
  // The companion replaces its keyed style when choices change.
  const isMarker = (node: Node) => node instanceof Element
    && (node.matches(`style[${marker}]`) || node.matches('meta[name="hotz-glass-host"]'));
  const observer = new MutationObserver(records => {
    if (records.some(r => (r.type === "attributes" && isMarker(r.target)) || Array.from(r.addedNodes).some(isMarker) || Array.from(r.removedNodes).some(isMarker))) sync();
  });
  observer.observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ["content"] });
  sync();
  return () => { observer.disconnect(); stop?.(); };
}
