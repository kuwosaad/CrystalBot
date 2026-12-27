import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import type { GlassTint, Wallpaper, WallpaperCopy, WallpaperSnapshot, WallpaperWrite } from "./wallpaper-contract";
import { isWallpaperSeed } from "./wallpaper-seed";
import { TEAM_NAME_MAX } from "../team/team";

export const WALLPAPER_MAX_IMAGE_CHARS = 700_000;
export const WALLPAPER_MAX_SIDE = 2560;
export const WALLPAPER_MAX_STORED_BYTES = 32 * 1024 * 1024;
export const WALLPAPER_MAX_SCOPES = 128;
const GLOBAL = "*";

export class WallpaperStoreError extends Error {
  constructor(message: string, readonly code: string) { super(message); }
}
const invalidImage = () => new WallpaperStoreError("Choose a valid photo again. This image could not be saved.", "invalid_wallpaper");
const invalidTint = () => new WallpaperStoreError("Choose a valid glass tint and try again.", "invalid_tint");

/** The chooser re-encodes oriented raster inputs. Strip metadata again at the server boundary. */
export function sanitizeWallpaperJpeg(image: string): Buffer {
  if (typeof image !== "string" || image.length > WALLPAPER_MAX_IMAGE_CHARS) {
    throw new WallpaperStoreError("This photo is too large. Choose a smaller photo.", "wallpaper_too_large");
  }
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(image);
  if (!match || match[1].length % 4 !== 0) throw invalidImage();
  const bytes = Buffer.from(match[1], "base64");
  if (bytes.toString("base64") !== match[1] || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw invalidImage();
  const parts: Buffer[] = [bytes.subarray(0, 2)];
  let offset = 2;
  let frame: number | null = null;
  let scans = 0;
  const components = new Set<number>();
  let quantization = false;
  let huffman = false;
  while (offset < bytes.length) {
    const start = offset;
    if (bytes[offset++] !== 0xff) throw invalidImage();
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) {
      if (offset !== bytes.length || !frame || !scans || !quantization || !huffman) throw invalidImage();
      parts.push(Buffer.from([0xff, 0xd9]));
      return Buffer.concat(parts);
    }
    if (![0xc0, 0xc2, 0xc4, 0xdb, 0xdd, 0xda, 0xfe].includes(marker) && !(marker >= 0xe0 && marker <= 0xef)) throw invalidImage();
    if (offset + 2 > bytes.length) throw invalidImage();
    const length = bytes.readUInt16BE(offset);
    const end = offset + length;
    if (length < 2 || end > bytes.length) throw invalidImage();
    const data = bytes.subarray(offset + 2, end);
    if (marker === 0xc0 || marker === 0xc2) {
      if (frame || data.length < 6 || data[0] !== 8) throw invalidImage();
      const height = data.readUInt16BE(1), width = data.readUInt16BE(3), count = data[5];
      if (!width || !height || width > WALLPAPER_MAX_SIDE || height > WALLPAPER_MAX_SIDE || ![1, 3].includes(count) || data.length !== 6 + count * 3) throw invalidImage();
      for (let i = 6; i < data.length; i += 3) {
        const sampling = data[i + 1];
        if (components.has(data[i]) || !(sampling >> 4) || (sampling >> 4) > 4 || !(sampling & 15) || (sampling & 15) > 4 || data[i + 2] > 3) throw invalidImage();
        components.add(data[i]);
      }
      frame = marker;
    }
    if (marker === 0xdb) {
      let i = 0;
      while (i < data.length) {
        const table = data[i++];
        if ((table >> 4) > 1 || (table & 15) > 3) throw invalidImage();
        i += (table >> 4) ? 128 : 64;
      }
      if (!data.length || i !== data.length) throw invalidImage();
      quantization = true;
    }
    if (marker === 0xc4) {
      let i = 0;
      while (i < data.length) {
        const table = data[i++];
        if ((table >> 4) > 1 || (table & 15) > 3 || i + 16 > data.length) throw invalidImage();
        const count = data.subarray(i, i + 16).reduce((sum, value) => sum + value, 0);
        if (!count || count > 256) throw invalidImage();
        i += 16 + count;
      }
      if (!data.length || i !== data.length) throw invalidImage();
      huffman = true;
    }
    if (marker === 0xdd && data.length !== 2) throw invalidImage();
    if (marker !== 0xfe && !(marker >= 0xe0 && marker <= 0xef)) parts.push(bytes.subarray(start, end));
    offset = end;
    if (marker === 0xda) {
      if (!frame || !quantization || !huffman || ++scans > 128) throw invalidImage();
      const count = data[0];
      if (!count || count > components.size || data.length !== 4 + 2 * count) throw invalidImage();
      const scanComponents = new Set<number>();
      for (let i = 1; i < 1 + 2 * count; i += 2) {
        if (!components.has(data[i]) || scanComponents.has(data[i]) || (data[i + 1] >> 4) > 3 || (data[i + 1] & 15) > 3) throw invalidImage();
        scanComponents.add(data[i]);
      }
      const ss = data[1 + 2 * count], se = data[2 + 2 * count], approx = data[3 + 2 * count];
      if (ss > se || se > 63 || (approx >> 4) > 13 || (approx & 15) > 13 || (frame === 0xc0 && (ss !== 0 || se !== 63 || approx !== 0))) throw invalidImage();
      const scanStart = offset;
      while (offset < bytes.length) {
        if (bytes[offset] !== 0xff) { offset++; continue; }
        const next = bytes[offset + 1];
        if (next === 0 || (next >= 0xd0 && next <= 0xd7)) { offset += 2; continue; }
        break;
      }
      if (offset === scanStart) throw invalidImage();
      parts.push(bytes.subarray(scanStart, offset));
    }
  }
  throw invalidImage();
}

function botKey(botId: string) {
  if (typeof botId !== "string" || !botId.trim() || botId.length > TEAM_NAME_MAX || /[\u0000-\u001f\u007f]/.test(botId)) {
    throw new WallpaperStoreError("Choose a bot before saving its wallpaper.", "invalid_wallpaper_bot");
  }
  return `bot:${botId}`;
}

function normalizeWallpaper(value: Wallpaper): { wallpaper: Wallpaper; bytes: Buffer } {
  if (!Number.isInteger(value.dim) || value.dim < 0 || value.dim > 100 || typeof value.matchColors !== "boolean" || !isWallpaperSeed(value.seed)) throw invalidImage();
  const bytes = sanitizeWallpaperJpeg(value.image);
  const boxOpacity = value.boxOpacity;
  if (boxOpacity !== undefined && (!Number.isInteger(boxOpacity) || boxOpacity < 0 || boxOpacity > 99)) throw invalidImage();
  return { bytes, wallpaper: { image: `data:image/jpeg;base64,${bytes.toString("base64")}`, seed: value.seed, dim: value.dim, matchColors: value.matchColors, ...(boxOpacity !== undefined && { boxOpacity }) } };
}

function normalizeTint(value: GlassTint): GlassTint {
  if (
    !value ||
    typeof value !== "object" ||
    !Number.isInteger(value.strength) ||
    value.strength < 0 ||
    value.strength > 100 ||
    typeof value.color !== "string" ||
    !/^#[0-9a-f]{6}$/i.test(value.color)
  ) {
    throw invalidTint();
  }
  return { strength: value.strength, color: value.color.toLowerCase() };
}

type Row = { image: Buffer | null; seed: string | null; dim: number | null; match_colors: number | null; box_opacity: number | null };
type TintRow = { strength: number; color: string };

/** Persistence is scoped to this plugin on the authenticated BB server, like the bot settings. */
export function createWallpaperStore(bb: BbPluginApi) {
  // Do not open storage at activation: lightweight test hosts and unrelated UI need no database.
  let active: ReturnType<typeof initialize> | undefined;
  function initialize() {
    const db = bb.storage.database();
    db.exec(`CREATE TABLE IF NOT EXISTS classic_wallpaper_meta (id INTEGER PRIMARY KEY CHECK(id = 1), revision TEXT NOT NULL);
      INSERT OR IGNORE INTO classic_wallpaper_meta VALUES (1, '0');
      CREATE TABLE IF NOT EXISTS classic_wallpapers (scope TEXT PRIMARY KEY, image BLOB, seed TEXT, dim INTEGER, match_colors INTEGER);
      -- The chat box style lives beside, not inside, the wallpaper table so older builds keep working unchanged.
      CREATE TABLE IF NOT EXISTS classic_wallpaper_boxes (scope TEXT PRIMARY KEY, boxes TEXT NOT NULL CHECK(boxes IN ('glass', 'clear')));
      -- The slider replaced the three box styles. Old rows still read as Clear 0 and Glass 50 until saved again.
      CREATE TABLE IF NOT EXISTS classic_wallpaper_box_opacity (scope TEXT PRIMARY KEY, opacity INTEGER NOT NULL CHECK(opacity BETWEEN 0 AND 99));
      -- Glass tint is stored independently so tint and wallpaper scopes never overwrite each other.
      CREATE TABLE IF NOT EXISTS classic_wallpaper_tint (scope TEXT PRIMARY KEY, strength INTEGER NOT NULL CHECK(typeof(strength) = 'integer' AND strength BETWEEN 0 AND 100), color TEXT NOT NULL CHECK(color GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]'));`);
    const readRevision = db.prepare("SELECT revision FROM classic_wallpaper_meta WHERE id = 1");
    const updateRevision = db.prepare("UPDATE classic_wallpaper_meta SET revision = ? WHERE id = 1");
    const readRow = db.prepare(`SELECT w.image, w.seed, w.dim, w.match_colors,
        COALESCE(o.opacity, CASE b.boxes WHEN 'clear' THEN 0 WHEN 'glass' THEN 50 END) AS box_opacity
      FROM classic_wallpapers w
      LEFT JOIN classic_wallpaper_box_opacity o ON o.scope = w.scope
      LEFT JOIN classic_wallpaper_boxes b ON b.scope = w.scope
      WHERE w.scope = ?`);
    const readTint = db.prepare("SELECT strength, color FROM classic_wallpaper_tint WHERE scope = ?");
    const upsertWallpaper = db.prepare("INSERT OR REPLACE INTO classic_wallpapers VALUES (?, ?, ?, ?, ?)");
    const deleteWallpaper = db.prepare("DELETE FROM classic_wallpapers WHERE scope = ?");
    const upsertOpacity = db.prepare("INSERT OR REPLACE INTO classic_wallpaper_box_opacity VALUES (?, ?)");
    const clearOpacity = db.prepare("DELETE FROM classic_wallpaper_box_opacity WHERE scope = ?");
    const clearLegacyBoxes = db.prepare("DELETE FROM classic_wallpaper_boxes WHERE scope = ?");
    const clearBoxes = (scope: string) => { clearOpacity.run(scope); clearLegacyBoxes.run(scope); };
    const upsert = (scope: string, image: Buffer | null, seed: string | null, dim: number | null, match: number | null, boxOpacity: number | null) => {
      upsertWallpaper.run(scope, image, seed, dim, match);
      clearBoxes(scope);
      if (boxOpacity !== null) upsertOpacity.run(scope, boxOpacity);
    };
    const upsertTint = db.prepare("INSERT OR REPLACE INTO classic_wallpaper_tint VALUES (?, ?, ?)");
    const usage = db.prepare("SELECT COUNT(*) AS count, COUNT(image) AS images, COALESCE(SUM(length(image)), 0) AS bytes FROM classic_wallpapers");
    const tintUsage = db.prepare("SELECT COUNT(*) AS count FROM classic_wallpaper_tint");
    const revision = () => (readRevision.get() as { revision: string }).revision;
    function snapshot(botId: string): WallpaperSnapshot {
      const key = botKey(botId);
      const own = readRow.get(key) as Row | undefined;
      const global = own ? undefined : readRow.get(GLOBAL) as Row | undefined;
      const row = own ?? global;
      const ownTint = readTint.get(key) as TintRow | undefined;
      const globalTint = ownTint ? undefined : readTint.get(GLOBAL) as TintRow | undefined;
      const tintRow = ownTint ?? globalTint;
      return {
        revision: revision(),
        source: own ? "bot" : global ? "all" : null,
        wallpaper: row?.image ? { image: `data:image/jpeg;base64,${row.image.toString("base64")}`, seed: row.seed!, dim: row.dim!, matchColors: row.match_colors === 1, ...(row.box_opacity !== null && { boxOpacity: row.box_opacity }) } : null,
        ...(tintRow && { tint: { strength: tintRow.strength, color: tintRow.color.toLowerCase() }, tintSource: (ownTint ? "bot" : "all") as "bot" | "all" }),
      };
    }
    const get = db.transaction((botId: string) => snapshot(botId));
    const write = db.transaction((input: WallpaperWrite, normalizedWallpaper: ReturnType<typeof normalizeWallpaper> | null | undefined, normalizedTint: GlassTint | undefined) => {
      if (revision() !== input.expectedRevision) throw new WallpaperStoreError("Wallpaper changed on another device. Reopen Wallpaper and try again.", "wallpaper_conflict");
      const scope = input.scope === "all" ? GLOBAL : botKey(input.botId);
      if (normalizedWallpaper !== undefined) {
        if (input.scope === "all") db.exec("DELETE FROM classic_wallpapers; DELETE FROM classic_wallpaper_boxes; DELETE FROM classic_wallpaper_box_opacity;");
        if (normalizedWallpaper) {
          const { bytes, wallpaper } = normalizedWallpaper;
          upsert(scope, bytes, wallpaper.seed, wallpaper.dim, wallpaper.matchColors ? 1 : 0, wallpaper.boxOpacity ?? null);
        } else if (input.scope === "all") {
          // A global reset clears every wallpaper override in the same transaction.
        } else {
          // A bot reset is a tombstone so an all-bots wallpaper cannot reappear.
          if (readRow.get(GLOBAL)) upsert(scope, null, null, null, null, null);
          else { deleteWallpaper.run(scope); clearBoxes(scope); }
        }
      }
      if (normalizedTint !== undefined) {
        if (input.scope === "all") db.exec("DELETE FROM classic_wallpaper_tint;");
        upsertTint.run(scope, normalizedTint.strength, normalizedTint.color);
      }
      const used = usage.get() as { count: number; images: number; bytes: number };
      const tints = tintUsage.get() as { count: number };
      if (used.images > WALLPAPER_MAX_SCOPES || used.count > 1024 || used.bytes > WALLPAPER_MAX_STORED_BYTES || tints.count > 1024) {
        throw new WallpaperStoreError("Wallpaper storage is full. Remove an old wallpaper and try again.", "wallpaper_storage_full");
      }
      updateRevision.run(randomUUID());
      return snapshot(input.botId);
    });
    const importTint = db.transaction((tint: GlassTint) => {
      if (readTint.get(GLOBAL)) return;
      upsertTint.run(GLOBAL, tint.strength, tint.color);
      updateRevision.run(randomUUID());
    });
    return { get, write, importTint };
  }
  const store = () => active ??= initialize();
  function get(botId: string): WallpaperSnapshot { botKey(botId); return store().get(botId); }
  function set(input: WallpaperWrite): WallpaperSnapshot {
    botKey(input.botId);
    if (!["bot", "all"].includes(input.scope) || typeof input.expectedRevision !== "string") throw invalidImage();
    if (input.wallpaper === undefined && input.tint === undefined) throw invalidImage();
    const normalizedWallpaper = input.wallpaper === undefined ? undefined : input.wallpaper === null ? null : normalizeWallpaper(input.wallpaper);
    const normalizedTint = input.tint === undefined ? undefined : normalizeTint(input.tint);
    const result = store().write.immediate(input, normalizedWallpaper, normalizedTint);
    return result;
  }
  // Reuse the stored JPEG. The write transaction checks the revision again
  // before replacing overrides, even if another client changed the source.
  function copyWallpaper(input: WallpaperCopy) {
    const { wallpaper } = get(input.botId);
    if (!wallpaper) throw new WallpaperStoreError("Wallpaper changed on another device. Reopen Wallpaper and try again.", "wallpaper_conflict");
    const { revision } = set({ ...input, scope: "all", wallpaper });
    return { revision };
  }
  return { get, set, copyWallpaper, importTint: (tint: GlassTint) => store().importTint.immediate(normalizeTint(tint)) };
}
