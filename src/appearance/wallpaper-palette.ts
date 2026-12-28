/** Primary hue, saturation, accent hue, busyness. No image bytes or URLs are retained. */
export type WallpaperSeed = string;
export type WallpaperPaletteOptions = {
  mode: "light" | "dark";
  match?: boolean;
  tintStrength?: number;
  /** Percentage, 0–100. */
  dim?: number;
  reducedTransparency?: boolean;
  /** How solid chat boxes and thinking are, 0 clear to 100 solid (the original look). */
  boxOpacity?: number;
  /** Average sRGB colour behind the messages, from measureWallpaperMiddle. */
  photo?: readonly [number, number, number];
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const finite = (value: number, fallback = 0) => Number.isFinite(value) ? value : fallback;

export { isWallpaperSeed } from "./wallpaper-seed";
import { isWallpaperSeed } from "./wallpaper-seed";

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const delta = max - min, lightness = (max + min) / 2;
  if (!delta) return [0, 0, lightness];
  const hue = max === r ? ((g - b) / delta + (g < b ? 6 : 0))
    : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return [hue * 60, delta / (1 - Math.abs(2 * lightness - 1)), lightness];
}

/** Call once on a small decoded RGBA thumbnail, rather than during scroll or render. */
export function extractWallpaperSeed(rgba: ArrayLike<number>): WallpaperSeed {
  const bins = Array.from({ length: 24 }, () => ({ weight: 0, saturation: 0 }));
  const pixels = Math.floor(rgba.length / 4);
  const stride = Math.max(1, Math.ceil(pixels / 4096));
  let weight = 0, luminance = 0, luminanceSquared = 0;
  for (let pixel = 0; pixel < pixels; pixel += stride) {
    const offset = pixel * 4;
    const alpha = clamp(finite(rgba[offset + 3]), 0, 255) / 255;
    if (alpha < 0.1) continue;
    const r = clamp(finite(rgba[offset]), 0, 255);
    const g = clamp(finite(rgba[offset + 1]), 0, 255);
    const b = clamp(finite(rgba[offset + 2]), 0, 255);
    const [h, s, l] = rgbToHsl(r, g, b);
    const y = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    weight += alpha;
    luminance += y * alpha;
    luminanceSquared += y * y * alpha;
    // Very dark, white and gray pixels must not drown out the photo's colour.
    const chromaWeight = alpha * s * Math.min(l, 1 - l) * 2;
    const bin = bins[Math.min(23, Math.floor(h / 15))];
    bin.weight += chromaWeight;
    bin.saturation += s * chromaWeight;
  }
  if (!weight) return "0,0,0,0";
  const dominant = bins.reduce((best, bin, index) => bin.weight > bins[best].weight ? index : best, 0);
  const bin = bins[dominant];
  const coloredWeight = bins.reduce((sum, entry) => sum + entry.weight, 0);
  // A few noisy colourful pixels do not turn an otherwise monochrome photo blue.
  const saturation = coloredWeight / weight < 0.035 ? 0 : Math.round(100 * bin.saturation / bin.weight);
  const mean = luminance / weight;
  const busy = Math.round(clamp(Math.sqrt(Math.max(0, luminanceSquared / weight - mean * mean)) * 200, 0, 100));
  const primaryHue = saturation ? dominant * 15 + 7 : 0;
  let secondary = dominant;
  for (let index = 0; index < bins.length; index++) {
    const distance = Math.min(Math.abs(index - dominant), 24 - Math.abs(index - dominant)) * 15;
    if (distance >= 45 && bins[index].weight >= bin.weight * 0.1
      && (secondary === dominant || bins[index].weight > bins[secondary].weight)) secondary = index;
  }
  const accentHue = saturation ? secondary * 15 + 7 : 0;
  return `${primaryHue},${saturation},${accentHue},${busy}`;
}

/** Average colour of the band where messages sit. Call once per photo on a small thumbnail. */
export function measureWallpaperMiddle(rgba: ArrayLike<number>, width: number, height: number): [number, number, number] {
  const sum = [0, 0, 0];
  let count = 0;
  for (let y = Math.floor(height * 0.2); y < Math.ceil(height * 0.9); y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      for (let channel = 0; channel < 3; channel++) sum[channel] += clamp(finite(rgba[offset + channel]), 0, 255);
      count++;
    }
  }
  return count ? sum.map((value) => Math.round(value / count)) as [number, number, number] : [128, 128, 128];
}

const relativeLuminance = (rgb: readonly number[]) => rgb.map((channel) => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);

/** Overlay cover, before dim, at the lowest point a message can sit (89%). */
const MESSAGE_BOTTOM_STOP = 0.18;

/** Solid at 100 (or when transparency is off), Clear below half, Glass in between. */
export function boxMode(boxOpacity: number | undefined, reducedTransparency?: boolean): "solid" | "glass" | "clear" {
  if (reducedTransparency || boxOpacity === undefined || !(boxOpacity < 100)) return "solid";
  return boxOpacity < 50 ? "clear" : "glass";
}

const mix = (base: readonly number[], top: readonly number[], cover: number) =>
  base.map((channel, index) => channel * (1 - cover) + top[index] * cover);
const contrastRatio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

function hslRgb(hue: number, saturation: number, lightness: number): [number, number, number] {
  const s = saturation / 100, l = lightness / 100;
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [channel(0), channel(8), channel(4)];
}

// Fraction of the photo retained by the readability guard before surface tint.
// Keep the CSS fallback and the optical renderer on the same bounds.
export const darkGlassRange = 0.20;
export const lightGlassRange = 0.27;
// Protect the glyphs, not the entire photograph. A channel ceiling turns
// bright colours into flat grey, even when the tint layer has zero alpha.
export function inkShadow(lightInk: boolean) {
  const edge = lightInk ? "black" : "white";
  return `0 0 1px ${edge}, 0 0 2px ${edge}, 0 1px 3px ${edge}`;
}

/** Variables are deliberately limited to wallpaper surfaces; status/code colours stay owned by Classic. */
export function wallpaperPalette(seed: WallpaperSeed | null | undefined, options: WallpaperPaletteOptions): Record<string, string> {
  const [sampleHue, sampleSaturation, sampleAccentHue, busy] = (isWallpaperSeed(seed) ? seed : "0,0,0,0").split(",").map(Number);
  const matching = options.match !== false;
  const hue = matching ? sampleHue : 210;
  const accentHue = matching ? sampleAccentHue : 210;
  const saturation = matching ? Math.min(48, sampleSaturation * 0.6) : 0;
  const dark = options.mode === "dark";
  const dim = clamp(finite(options.dim ?? 35, 35), 0, 100) / 100;
  const mode = boxMode(options.boxOpacity, options.reducedTransparency);
  const opacity = mode === "solid" ? 1 : clamp(finite(options.boxOpacity ?? 100, 100), 0, 100) / 100;
  const overlayColor = hslRgb(hue, saturation, 4);
  const textSaturation = Math.min(saturation, 12);
  // Messages sit between the lightest (24%) and darkest (89%) overlay stops, so a
  // measured photo is checked at both. Muted text is the faintest, so it sets the bar.
  const photo = options.photo;
  const grounds = photo && [0, MESSAGE_BOTTOM_STOP].map((minimum) => mix(photo, overlayColor, minimum + (1 - minimum) * dim));
  const muted = (lightText: boolean) => relativeLuminance(hslRgb(hue, textSaturation, lightText ? 84 : 31));
  const surfaceRgb = (lightText: boolean) => hslRgb(hue, saturation * 0.5, lightText ? 8 : 97);
  const worst = (lightText: boolean, cover: number) => grounds ? Math.min(...grounds.map((ground) =>
    contrastRatio(muted(lightText), relativeLuminance(mix(ground, surfaceRgb(lightText), cover))))) : Infinity;
  // The least cover, from start, that keeps text readable everywhere in the chat.
  const coverFor = (lightText: boolean, start: number) => {
    let cover = start;
    while (cover < 0.95 && worst(lightText, cover) < 4.5) cover = Math.min(0.95, cover + 0.05);
    return cover;
  };
  // On a nearly clear box the text sits on the photo, so it follows the photo
  // rather than the theme: a dimmed or dark photo gets light text even in light
  // mode. If neither text colour works on the bare photo, light text gets a dark
  // backdrop. Before the photo is measured, guess from dim.
  let photoDark = dark || dim >= 0.5;
  if (grounds) {
    const light = worst(true, 0), deep = worst(false, 0);
    photoDark = Math.max(light, deep) < 4.5 || light >= deep;
  }
  const tone = mode === "clear" ? photoDark : dark;
  const solidAlpha = (dark ? 0.80 : 0.86) + busy / 100 * 0.02;
  const clear = options.tintStrength === 0 && !options.reducedTransparency;
  const target = opacity * solidAlpha;
  // The slider sets the cover; it only rises above that when text would be hard to read.
  const alpha = options.reducedTransparency ? 1 : mode === "solid" ? solidAlpha : grounds ? coverFor(tone, target) : target;
  const raised = (minimum: number) => options.reducedTransparency ? 1 : mode === "solid" ? Math.max(minimum, alpha) : Math.min(0.9, alpha + 0.14);
  // Keep the lower half clear, then ramp to the original Solid covers.
  // Missing opacity and reduced transparency must match the unguarded palette.
  const userSolid = 0.92, strongSolid = 0.96;
  const guarded = (clear: number, solid: number) =>
    options.reducedTransparency ? 1 : clear + Math.max(0, 2 * opacity - 1) ** 2 * (solid - clear);
  const color = (s: number, l: number, a = 1, h = hue) => {
    const rgb = hslRgb(h, s, l).join(", ");
    return a === 1 ? `rgb(${rgb})` : `rgba(${rgb}, ${a.toFixed(3)})`;
  };
  const overlayRgb = overlayColor.join(", ");
  const stops = [0.18, 0, 0.03, MESSAGE_BOTTOM_STOP, 0.25].map(minimum => (minimum + (1 - minimum) * dim).toFixed(3));
  const overlay = stops.map((alpha, i) => `rgba(${overlayRgb}, ${alpha}) ${[0, 24, 44, 89, 100][i]}%`).join(", ");
  return {
    "--wallpaper-surface": color(saturation * 0.5, tone ? 8 : 97, alpha),
    "--wallpaper-surface-strong": color(saturation * 0.5, tone ? 9 : 97, mode === "clear" ? 0.72 : raised(strongSolid)),
    "--wallpaper-surface-user": color(saturation * 0.7, tone ? 15 : 93, mode === "clear" ? alpha : raised(userSolid)),
    "--wallpaper-ink": tone ? "light" : "dark",
    "--wallpaper-text": color(textSaturation, mode === "clear" ? (tone ? 98 : 6) : tone ? 97 : 9),
    "--wallpaper-text-muted": color(Math.min(saturation, 12), tone ? 84 : 31),
    "--wallpaper-accent": color(saturation, tone ? 81 : 24, 1, accentHue),
    "--wallpaper-accent-text": color(Math.min(saturation, 14), tone ? 9 : 98),
    "--wallpaper-border": color(saturation * 0.5, tone ? 86 : 22, tone ? 0.32 : 0.25),
    "--wallpaper-overlay": `linear-gradient(180deg, ${overlay})`,
    // A guarded backdrop already supplies contrast. Keep the slider's tint
    // separate from the heavier covers needed on unprotected wallpaper.
    "--wallpaper-glass-base": color(saturation * 0.5, tone ? 8 : 97, guarded(target * 0.32, solidAlpha)),
    "--wallpaper-glass-user": color(saturation * 0.7, tone ? 15 : 93, guarded(target * 0.42, userSolid)),
    "--wallpaper-glass-strong": color(saturation * 0.5, tone ? 9 : 97, guarded((clear ? 0 : 0.16) + target * 0.32, strongSolid)),
    "--wallpaper-glass-muted": color(textSaturation, tone ? 92 : 14),
    "--wallpaper-glass-accent": color(saturation, tone ? 94 : 11, 1, accentHue),
    "--wallpaper-ink-shadow": clear ? inkShadow(tone) : "initial",
    "--wallpaper-clear": clear ? "1" : "0",
    "--wallpaper-frost-filter": clear ? "brightness(1)" : tone ? `brightness(${darkGlassRange})` : `invert(1) brightness(${lightGlassRange}) invert(1)`,
    "--wallpaper-optics": [...overlayColor, Number(tone), ...stops].join(" "),
    "--wallpaper-blur": options.reducedTransparency || alpha < 0.01 ? "0px" : mode === "clear" ? "12px" : `${Math.round(20 + busy / 10)}px`,
    // Lifts text that sits on the photo itself.
    "--wallpaper-text-shadow": tone ? "0 1px 8px rgb(0 0 0 / .65)" : "0 1px 8px rgb(255 255 255 / .8)",
    // Thinking and live work follow the same slider as the message boxes.
    "--wallpaper-float-text": color(textSaturation, mode === "clear" ? (tone ? 98 : 6) : tone ? 97 : 9),
    "--wallpaper-float-muted": color(textSaturation, tone ? 84 : 31),
    "--wallpaper-float-shadow": tone ? "0 1px 8px rgb(0 0 0 / .65)" : "0 1px 8px rgb(255 255 255 / .8)",
    "--wallpaper-float-backdrop": alpha < 0.01 ? "transparent" : color(saturation * 0.5, tone ? 8 : 97, alpha),
    "--wallpaper-float-blur": options.reducedTransparency || alpha < 0.01 ? "0px" : mode === "clear" ? "12px" : `${Math.round(20 + busy / 10)}px`,
  };
}
