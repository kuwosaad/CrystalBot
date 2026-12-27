import type { GlassTint } from "./wallpaper-contract";

export const clearTint: GlassTint = { strength: 0, color: "#000000" };

// Full strength still lets half the wallpaper through. Keep very bright
// colours translucent under light ink, and dark colours under dark ink.
export function glassTintCss(tint: GlassTint, dark = document.documentElement.classList.contains("dark")) {
  const channels = [1, 3, 5].map(i => parseInt(tint.color.slice(i, i + 2), 16));
  const brightness = Math.max(...channels.map(channel => dark ? channel : 255 - channel)) / 255;
  const opacity = tint.strength / 100 * (0.5 - 0.3 * brightness);
  return `rgb(${channels.join(" ")} / ${Number(opacity.toFixed(4))})`;
}

export function legacyGlassTint(values: Record<string, unknown>): GlassTint | undefined {
  const { tintStrength, tintColor } = values;
  const strength = tintStrength === "strong" ? 30 : tintStrength === "medium" ? 20 : tintStrength === "subtle" ? 10 : 0;
  if (!strength || typeof tintColor !== "string") return;
  const hex = tintColor.trim().toLowerCase();
  if (!/^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/.test(hex)) return;
  return { strength, color: hex.length === 4 ? "#" + hex.slice(1).replace(/./g, c => c + c) : hex };
}
