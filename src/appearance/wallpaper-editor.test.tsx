// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WallpaperEditor } from "./wallpaper-editor";
import type { GlassTint, Wallpaper, WallpaperSnapshot } from "./wallpaper-contract";

vi.mock("./wallpaper-photo", () => ({ prepareWallpaper: vi.fn(), measureWallpaperPhoto: vi.fn() }));
const photo: Wallpaper = { image: "data:image/jpeg;base64,cGhvdG8=", seed: "120,30,40,50", dim: 35, matchColors: true };
const initial: WallpaperSnapshot = { revision: "1", wallpaper: photo, source: "bot" };
beforeEach(() => { vi.resetAllMocks(); });
afterEach(cleanup);

const savedTint: GlassTint = { strength: 25, color: "#1a2b3c" };
const withTint: WallpaperSnapshot = { ...initial, tint: savedTint, tintSource: "bot" };
it("applies both values from Solid, keeps Dim and colour and reloads Clear", async () => {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const view = render(<WallpaperEditor name="Chief" initial={withTint} onSave={onSave} onClose={vi.fn()} />);
  const opacity = view.getByLabelText("Glass opacity") as HTMLInputElement;
  const tint = view.getByLabelText("Glass tint") as HTMLInputElement;
  expect(opacity.value).toBe("100");
  for (const [name, value, cover] of [["Soft", "25", "35"], ["Rich", "60", "75"], ["Clear", "0", "0"]]) {
    const button = view.getByRole("button", { name });
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect([tint.value, opacity.value]).toEqual([value, cover]);
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(opacity, { target: { value: "100" } });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(tint.value).toBe(value);
  }
  fireEvent.click(view.getByRole("button", { name: "Clear" }));
  fireEvent.change(tint, { target: { value: "42" } });
  expect(opacity.value).toBe("0");
  expect(view.getByRole("button", { name: "Clear" }).getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(view.getByRole("button", { name: "Clear" }));
  fireEvent.click(view.getByRole("button", { name: "Done" }));
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ ...photo, boxOpacity: 0 }, "bot", { ...savedTint, strength: 0 });
  view.unmount();
  const [wallpaper, , saved] = onSave.mock.calls[0];
  const reopened = render(<WallpaperEditor name="Chief" initial={{ ...withTint, wallpaper, tint: saved }} onSave={onSave} onClose={vi.fn()} />);
  expect(reopened.getByRole("button", { name: "Clear" }).getAttribute("aria-pressed")).toBe("true");
});

it("requires explicit photo sharing for a look in either scope order", () => {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const view = render(<WallpaperEditor name="Chief" initial={initial} onSave={onSave} onClose={vi.fn()} />);
  const click = (name: string) => fireEvent.click(view.getByRole("button", { name }));
  click("Clear");
  fireEvent.change(view.getByLabelText("Apply to"), { target: { value: "all" } });
  click("Done");
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.click(view.getByLabelText("Copy this wallpaper to all bots"));
  click("Soft");
  click("Done");
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.click(view.getByLabelText("Copy this wallpaper to all bots"));
  click("Done");
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ ...photo, boxOpacity: 35 }, "all", { strength: 25, color: "#000000" });
});

it("saves an explicit Clear even if the old installation has no tint or photo", () => {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const view = render(<WallpaperEditor name="Chief" initial={{ revision: "0", source: null, wallpaper: null }}
    onSave={onSave} onClose={vi.fn()} />);
  fireEvent.click(view.getByRole("button", { name: "Clear" }));
  fireEvent.click(view.getByRole("button", { name: "Done" }));
  expect(onSave).toHaveBeenCalledExactlyOnceWith(undefined, "bot", { strength: 0, color: "#000000" });
});
