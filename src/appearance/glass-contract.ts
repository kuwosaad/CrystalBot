// A style in <head> exists only for the companion's active generation.
// No photo, bot identity or preference store crosses this boundary.
const marker = "data-hotz-glass-v1";
export const glassEnabled = (key: string) => `:has(> head > style[${marker}~="${key}"])`;
export type PhotoEffect = "sidebar" | "messages" | "replies" | "activity" | "results" | "composer" | "sample" | "reflections" | "blur" | "edges" | "colour";

export function watchLensEffects(editor: boolean, start: (enabled: Set<PhotoEffect>) => () => void) {
  let previous = "";
  let stop: (() => void) | undefined;
  function sync() {
    const flags = document.head.querySelector(`:scope > style[${marker}]`)?.getAttribute(marker)?.split(" ") ?? [];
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
  const isMarker = (node: Node) => node instanceof HTMLStyleElement && node.hasAttribute(marker);
  const observer = new MutationObserver(records => {
    if (records.some(r => Array.from(r.addedNodes).some(isMarker) || Array.from(r.removedNodes).some(isMarker))) sync();
  });
  observer.observe(document.head, { childList: true });
  sync();
  return () => { observer.disconnect(); stop?.(); };
}
