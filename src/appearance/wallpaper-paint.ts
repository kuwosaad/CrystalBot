import type { Wallpaper } from "./wallpaper-contract";
import { boxMode, wallpaperPalette } from "./wallpaper-palette";
import { measureWallpaperPhoto } from "./wallpaper-photo";

// The drawer translates the chat. Keep one stationary layer behind both siblings.
// Different wallpapers in split view fall back to pane-local backgrounds.
export function paintWallpaper(target: HTMLElement, photo: Wallpaper, surface: "settings" | "chat", tintStrength = 0) {
  const media = window.matchMedia?.("(prefers-reduced-transparency: reduce)");
  const forced = window.matchMedia?.("(forced-colors: active)");
  const supported = window.CSS?.supports?.("backdrop-filter", "blur(1px)") ?? false;
  const theme = document.documentElement;
  const original = target.style.backgroundImage;
  const shell = target.closest<HTMLElement>("[data-app-shell]");
  const art = document.createElement("div");
  art.setAttribute("aria-hidden", "true");
  art.dataset.wallpaperArt = "";
  const image = 'var(--wallpaper-overlay), url("' + photo.image + '")';
  art.style.backgroundImage = image;
  target.style.setProperty("--wallpaper-image", image);
  shell?.append(art);
  const syncShared = () => {
    if (!shell) return;
    const layers = Array.from(shell.querySelectorAll<HTMLElement>(":scope > [data-wallpaper-art]"));
    const first = layers[0];
    shell.toggleAttribute("data-wallpaper-shared", !!first && layers.every(layer =>
      layer.style.backgroundImage === first.style.backgroundImage &&
      layer.style.getPropertyValue("--wallpaper-overlay") === first.style.getPropertyValue("--wallpaper-overlay")));
  };
  let middle: [number, number, number] | undefined;
  let disposed = false;
  const update = () => {
    const solid = media?.matches || forced?.matches || !supported;
    const colors = wallpaperPalette(photo.seed, {
      mode: theme.classList.contains("dark") ? "dark" : "light",
      tintStrength, match: photo.matchColors, dim: photo.dim, reducedTransparency: solid, boxOpacity: photo.boxOpacity, photo: middle,
    });
    target.dataset.wallpaperInk = colors["--wallpaper-ink"];
    target.dataset.wallpaperBoxes = boxMode(photo.boxOpacity, solid);
    for (const [key, value] of Object.entries(colors)) target.style.setProperty(key, value);
    art.style.setProperty("--wallpaper-overlay", colors["--wallpaper-overlay"]);
    art.style.setProperty("--wallpaper-surface-strong", colors["--wallpaper-surface-strong"]);
    syncShared();
    return Object.keys(colors);
  };
  const properties = update();
  // Text on the photo picks light or dark from how bright the photo really is.
  const stopMeasuring = measureWallpaperPhoto(photo.image, (measured) => { if (!disposed) { middle = measured; update(); } });
  target.dataset.chatWallpaper = surface;
  target.style.backgroundImage = image;
  const observer = new MutationObserver(update);
  observer.observe(theme, { attributes: true, attributeFilter: ["class"] });
  media?.addEventListener("change", update);
  forced?.addEventListener("change", update);
  return () => {
    disposed = true;
    stopMeasuring();
    observer.disconnect();
    art.remove();
    syncShared();
    media?.removeEventListener("change", update);
    forced?.removeEventListener("change", update);
    delete target.dataset.chatWallpaper;
    delete target.dataset.wallpaperInk;
    delete target.dataset.wallpaperBoxes;
    target.style.backgroundImage = original;
    target.style.removeProperty("--wallpaper-image");
    for (const key of properties) target.style.removeProperty(key);
  };
}
