import { useMotionLevel } from "./motion";
import {
  experimental_Icon as Icon,
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
} from "@get-bb/plugin-sdk/app";
import { lazy, Suspense, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { inkShadow } from "./wallpaper-palette";
import { glassEnabled } from "./glass-contract";
import { glassTintCss } from "./glass-tint";
import { wallpaperContract, type GlassTint, type WallpaperSnapshot } from "./wallpaper-contract";
import { onLoaded } from "../interface/ui-shared";

const WallpaperEditor = lazy(async () => ({ default: (await import("./wallpaper-editor")).WallpaperEditor }));

// The authored sheet is large, so only a chat that uses it downloads it.
let sheet: string | undefined;
export async function loadWallpaperStyle() {
  return sheet ??= (await import("./wallpaper-style")).wallpaperStyle;
}

function useWallpaperStyle(needed: boolean) {
  const [css, setCss] = useState(sheet);
  useLayoutEffect(() => {
    if (needed && !css) return onLoaded(loadWallpaperStyle(), loaded => { setCss(loaded); return () => {}; });
  }, [needed, css]);
  return needed ? css : undefined;
}

// The dock and drawer are siblings of the pane. Follow the focused pane
// when split, without inheriting one bot's tint into another bot's chat.
let nextMount = 0;
export function paintGlassTint(target: HTMLElement, tint: GlassTint | undefined, hasPhoto = target.hasAttribute("data-chat-wallpaper")) {
  const id = `data-hotz-tint-${++nextMount}`;
  const pane = `[${id}]`;
  const chrome = '[data-sidebar="panel"]';
  const style = document.createElement("style");
  const dark = tint ? glassTintCss(tint, true) : "transparent";
  const light = tint ? glassTintCss(tint, false) : "transparent";
  // The standalone companion also paints a theme backing under the tint.
  // Override only active glass, leaving opaque fallbacks and wallpaper Boxes alone.
  const bare = `${pane}:not([data-chat-wallpaper])`;
  const clearPhoto = !tint?.strength && hasPhoto;
  style.textContent = `
    ${chrome}, #focus-layout, [data-running-widget-root], body:has(${pane}:focus-within) :is(${chrome}, #focus-layout, [data-running-widget-root]) {
      --hotz-clear-icon: ${clearPhoto ? "drop-shadow(0 0 1px black) drop-shadow(0 1px 2px black)" : "initial"};
      --hotz-clear-shadow: ${clearPhoto ? inkShadow(true) : "initial"};
      --hotz-clear-shadow-light: ${clearPhoto ? inkShadow(false) : "initial"};
      --hotz-clear-base: ${clearPhoto ? "transparent" : "initial"};
      --hotz-clear-filter: ${clearPhoto ? "brightness(1)" : "initial"};
    }
    ${!tint || tint.strength ? "" : `
      html${glassEnabled("pill")} ${bare} [data-classic-glass-pill]:not([data-bot-header-center]),
      html${glassEnabled("helpers")} ${bare} [data-classic-glass-pill][data-bot-header-center] {
        --classic-pill-tint:transparent;
      }
      html${glassEnabled("composer")} ${bare}:has([data-classic-glass-header])
        [data-app-composer-role="primary"] [data-follow-up-composer] form[data-promptbox],
      html${glassEnabled("composer")} ${bare}:has([data-classic-glass-header])
        [data-chief-view] [data-app-composer-role="secondary"] [data-follow-up-composer] form[data-promptbox] {
        --glass-smoke:transparent!important;
        background-color:transparent!important;
        backdrop-filter:blur(var(--hotz-blur,16px)) saturate(var(--hotz-saturation,120%));
      }
      html${glassEnabled("replies")} ${bare}:has([data-classic-glass-header])
        [data-scroll-landmark-id="thread-unread-divider"] + [data-timeline-row-id]
        > [data-message-column="assistant"] > [data-sidebar-swipe-selectable] {
        background-color:transparent!important;
      }
    `}

    ${pane}, ${chrome}, body:has(${pane}:focus-within) ${chrome} {
      --hotz-glass-tint: ${light};
    }
    html.dark ${pane}:not([data-wallpaper-ink="dark"]), ${pane}[data-wallpaper-ink="light"],
    html.dark ${chrome}, html.dark body:has(${pane}:focus-within) ${chrome},
    #focus-layout, body:has(${pane}:focus-within) #focus-layout {
      --hotz-glass-tint: ${dark};
    }
    ${pane} [data-wallpaper-ink="dark"] { --hotz-glass-tint: ${light}; }
    ${pane} [data-wallpaper-ink="light"] { --hotz-glass-tint: ${dark}; }
  `;
  target.setAttribute(id, "");
  document.head.append(style);
  return () => { style.remove(); target.removeAttribute(id); };
}

export function resolveWallpaperTarget(element: HTMLElement | null | undefined, surface: "settings" | "chat" | "draft") {
  const pane = element?.closest<HTMLElement>("[data-split-pane-id]") ?? null;
  if (surface === "settings") return pane ?? element?.closest<HTMLElement>("[data-agent-peek]") ?? null;
  return pane ?? (surface === "draft" ? element ?? null : null);
}

export function useWallpaper(name: string, anchor: HTMLElement | RefObject<HTMLElement | null>,
  surface: "settings" | "chat" | "draft", moving = false) {
  const query = useRpcQuery({ contract: wallpaperContract, method: "getWallpaper", input: { botId: name } });
  const { wallpaper: photo, tint } = query.data ?? {};
  const loaded = query.data !== undefined;
  const css = useWallpaperStyle(surface === "settings" || !!photo || !!tint);
  const element = () => anchor instanceof HTMLElement ? anchor : anchor.current;
  const pane = () => element()?.closest<HTMLElement>("[data-split-pane-id]");
  const target = () => resolveWallpaperTarget(element(), surface);
  useLayoutEffect(() => {
    const root = target();
    // Callers render the sheet in the same commit, so the photo never paints unstyled.
    if (root && photo && css) return onLoaded(import("./wallpaper-paint"), paint =>
      paint.paintWallpaper(root, photo, surface === "settings" ? "settings" : "chat", tint?.strength));
  }, [anchor, surface, photo?.image, photo?.dim, photo?.boxOpacity, photo?.matchColors, photo?.seed, css, tint?.strength]);
  useLayoutEffect(() => {
    const root = pane() ?? target();
    if (root && loaded) return paintGlassTint(root, tint, !!photo && !!css);
  }, [anchor, surface, loaded, tint?.strength, tint?.color, name, !!photo, css]);
  // A palette edit or query refetch must not re-upload the photo or flash frost.
  const image = photo?.image;
  useLayoutEffect(() => {
    const root = target();
    if (root && image) return onLoaded(import("./wallpaper-glass"), glass => glass.watchWallpaperGlass(root, image, moving));
  }, [anchor, surface, image, moving]);
  return { ...query, css };
}

export function ChatWallpaper({ name, headerRow }: { name: string; headerRow: HTMLElement }) {
  const { css } = useWallpaper(name, headerRow, "chat", useMotionLevel() === "full");
  return css ? <style>{css}</style> : null;
}

export function WallpaperSettings({ name, icon }: { name: string; icon?: ReactNode }) {
  const copy = useRpcMutation({ contract: wallpaperContract, method: "copyWallpaper" });
  const save = useRpcMutation({ contract: wallpaperContract, method: "setWallpaper" });
  const button = useRef<HTMLButtonElement>(null);
  // Keep the revision the user actually saw even when another device makes a change.
  const [editing, setEditing] = useState<WallpaperSnapshot | null>(null);
  const query = useWallpaper(name, button, "settings");
  const photo = query.data?.wallpaper;
  return <>
    {query.css && <style>{query.css}</style>}
    <button ref={button} type="button" data-wallpaper-open="" aria-haspopup="dialog"
      onClick={() => query.data ? setEditing(query.data) : void query.refetch()}>
      {icon ?? <Icon name="Image" className="size-5 shrink-0 text-muted-foreground" aria-hidden />}
      Wallpaper
      {photo && <img src={photo.image} alt="" />}
    </button>
    {!query.data && <p className="px-2 py-2 text-sm text-muted-foreground" role="status">{query.error || !navigator.onLine
      ? "Couldn't load wallpaper. Check your connection and tap Wallpaper to retry." : "Loading wallpaper…"}</p>}
    {editing && <Suspense fallback={<span role="status">Loading editor…</span>}><WallpaperEditor name={name} initial={editing} onClose={() => setEditing(null)}
      onSave={async (wallpaper, scope, nextTint) => {
        if (!navigator.onLine) throw new Error("You're offline. Reconnect and tap Done to save.");
        if (wallpaper === undefined && nextTint === undefined) return;
        try {
          const request = { botId: name, expectedRevision: editing.revision, ...(nextTint && { tint: nextTint }) };
          if (scope === "all" && wallpaper && wallpaper === editing.wallpaper) {
            await copy.mutate(request);
          } else {
            await save.mutate({ ...request, scope, ...(wallpaper !== undefined && { wallpaper }) });
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          if (message.includes("Wallpaper changed")) {
            void query.refetch();
            throw new Error("Wallpaper changed on another device. Reopen Wallpaper to see it.");
          }
          if (message.includes("storage is full")) throw new Error("Wallpaper storage is full. Remove an old wallpaper and try again.");
          throw new Error("Couldn't save wallpaper. Check your connection and try Done again.");
        }
      }} /></Suspense>}
  </>;
}
