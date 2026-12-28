import { createRequire } from "node:module";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { expect, it } from "vitest";
import { createWallpaperStore } from "./wallpaper-store";

it("retains an explicit zero override over the team tint across store reload and legacy import", () => {
  const Database = createRequire(import.meta.url)("better-sqlite3");
  const db = new Database(":memory:");
  try {
    const host = { storage: { database: () => db } } as BbPluginApi;
    const store = createWallpaperStore(host);
    const team = { strength: 60, color: "#234567" };
    const zero = { ...team, strength: 0 };
    store.importTint(team);
    store.set({ botId: "Builder", scope: "bot", expectedRevision: store.get("Builder").revision, tint: zero });
    const reopened = createWallpaperStore(host);
    reopened.importTint({ ...team, strength: 30 });
    expect(reopened.get("Builder")).toMatchObject({ tint: zero, tintSource: "bot" });
    expect(reopened.get("Chief")).toMatchObject({ tint: team, tintSource: "all" });
  } finally { db.close(); }
});
