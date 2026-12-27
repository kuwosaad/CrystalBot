import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { TEAM_NAME_MAX } from "../team/team";
import { isWallpaperSeed } from "./wallpaper-seed";

const botId = z.string().trim().min(1).max(TEAM_NAME_MAX).regex(/^[^\x00-\x1f\x7f]+$/);
const wallpaper = z.object({
  image: z.string().max(700000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/),
  seed: z.string().max(15).refine(isWallpaperSeed),
  dim: z.number().int().min(0).max(100),
  matchColors: z.boolean(),
  /** How solid chat boxes and thinking are, 0 clear to 100 solid. Missing means 100, the original look. */
  boxOpacity: z.number().int().min(0).max(99).optional(),
}).strict();
const glassTint = z.object({
  strength: z.number().int().min(0).max(100),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
}).strict();
const revision = z.string().min(1).max(100);
const scope = z.enum(["bot", "all"]);
const snapshot = z.object({
  revision,
  wallpaper: wallpaper.nullable(),
  source: scope.nullable(),
  tint: glassTint.optional(),
  tintSource: scope.optional(),
}).strict();
const write = z.object({
  botId,
  scope,
  expectedRevision: revision,
  wallpaper: wallpaper.nullable().optional(),
  tint: glassTint.optional(),
}).strict().refine((value) => value.wallpaper !== undefined || value.tint !== undefined, "Supply a wallpaper or glass tint.");

const copy = z.object({ botId, expectedRevision: revision, tint: glassTint.optional() }).strict();
export type WallpaperCopy = z.infer<typeof copy>;
export type GlassTint = z.infer<typeof glassTint>;
export type Wallpaper = z.infer<typeof wallpaper>;
export type WallpaperSnapshot = z.infer<typeof snapshot>;
export type WallpaperWrite = z.infer<typeof write>;
export const wallpaperContract = defineRpcContract({
  getWallpaper: { input: z.object({ botId }).strict(), output: snapshot, tags: () => ["wallpapers"] },
  copyWallpaper: { input: copy, output: z.object({ revision }).strict() },
  setWallpaper: { input: write, output: snapshot },
});
