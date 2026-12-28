// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { paintGlassTint } from "./wallpaper-app";
import { wallpaperPalette } from "./wallpaper-palette";

it.each(["dark", "light"] as const)("keeps zero tint and opacity clear in %s mode with a solid accessibility fallback", mode => {
  const options = { mode, dim: 0, boxOpacity: 0, tintStrength: 0 };
  const clear = wallpaperPalette(null, options);
  expect(clear["--wallpaper-frost-filter"]).toBe("brightness(1)");
  expect(clear["--wallpaper-clear"]).toBe("1");
  expect(clear["--wallpaper-ink-shadow"]).toContain("1px");
  const solid = wallpaperPalette(null, { ...options, reducedTransparency: true });
  expect(solid["--wallpaper-clear"]).toBe("0");
  for (const role of ["base", "user", "strong"]) {
    expect(clear["--wallpaper-glass-" + role]).toMatch(/, 0\.000\)$/);
    expect(solid["--wallpaper-glass-" + role]).toMatch(/^rgb\(/);
  }
  expect(wallpaperPalette(null, { ...options, tintStrength: 25 })["--wallpaper-clear"]).toBe("0");
});

it("keeps native Focus paint without a photo and clears the backing even before lazy photo paint loads", () => {
  const pane = document.createElement("main");
  const zero = { strength: 0, color: "#000000" };
  const previous = document.head.childElementCount;
  for (const hasPhoto of [false, true]) {
    const stop = paintGlassTint(pane, zero, hasPhoto);
    try {
      const css = document.head.lastElementChild?.textContent;
      expect(css).toContain("--hotz-clear-base: " + (hasPhoto ? "transparent" : "initial"));
      expect(css).toContain('meta[name="hotz-glass-host"][content="0"]');
    } finally { stop(); }
    expect(document.head.childElementCount).toBe(previous);
    expect(pane.attributes.length).toBe(0);
  }
});

it("treats the unified settings pane as a profile, leaving chat lenses to chats", async () => {
  const { attachWallpaperGlass } = await import("./wallpaper-glass");
  const pane = document.createElement("main");
  pane.innerHTML = "<section data-crystalbot-settings></section>";
  const listen = vi.spyOn(document, "addEventListener");
  try {
    const stop = attachWallpaperGlass(pane, "", new Set(["messages"]));
    stop();
    expect(listen.mock.calls.map(call => call[0])).not.toContain("visibilitychange");
  } finally { listen.mockRestore(); }
});
