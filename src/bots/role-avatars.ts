import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join, normalize } from "node:path";
import { z } from "zod";
import {
  AVATAR_LIBRARY_MAX,
  ROLE_AVATAR_MAX_BYTES,
  type AvatarLibraryItem,
  type AvatarPreviewItem,
  type RoleAvatarRecord,
} from "./role-avatars-contract";

export {
  roleAvatarsContract,
  type AvatarLibraryItem,
  type RoleAvatarRecord,
} from "./role-avatars-contract";

const PREFIX = "role-avatar:";
const LIBRARY_ID = /^[a-z0-9][a-z0-9_-]{0,40}\/[a-z0-9][a-z0-9_-]{0,40}$/i;
const DATA_URL = /^data:(image\/(?:webp|gif|png|jpeg));base64,([A-Za-z0-9+/=]+)$/;

/** Compact pointer persisted in KV (< 500 bytes); binary image bytes stay on disk. */
const storedAvatarPointer = z.object({
  id: z.string(),
  label: z.string(),
  sourcePath: z.string(),
  stillPath: z.string().nullable().optional(),
  updatedAt: z.number(),
}).strict();
type StoredAvatarPointer = z.infer<typeof storedAvatarPointer>;

export class RoleAvatarError extends Error {
  constructor(message: string, readonly code: string, readonly hint?: string) {
    super(message);
  }
}

const key = (role: string) => `${PREFIX}${role.trim().toLocaleLowerCase()}`;

function mimeFromBuffer(buf: Buffer): string | null {
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  if (buf.length >= 6 && (buf.subarray(0, 6).toString("ascii") === "GIF89a" || buf.subarray(0, 6).toString("ascii") === "GIF87a")) {
    return "image/gif";
  }
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  return null;
}

function extFromMime(mime: string): string {
  if (mime === "image/webp") return ".webp";
  if (mime === "image/gif") return ".gif";
  if (mime === "image/jpeg") return ".jpg";
  return ".png";
}

function toDataUrl(mime: string, buf: Buffer): string {
  return `data:${mime};base64,${buf.toString("base64")}`;
}

async function readImageFile(filePath: string): Promise<{ dataUrl: string; stillDataUrl: string | null; path: string; stillPath: string | null }> {
  const normalized = normalize(filePath);
  const info = await stat(normalized).catch(() => null);
  let target = normalized;
  let stillCandidate: string | null = null;

  if (info?.isDirectory()) {
    for (const candidate of ["avatar.webp", "avatar.gif", "still.png", "open.png"]) {
      const full = join(normalized, candidate);
      const st = await stat(full).catch(() => null);
      if (st?.isFile()) {
        target = full;
        break;
      }
    }
    stillCandidate = join(normalized, "still.png");
  } else if (info?.isFile()) {
    stillCandidate = join(normalized, "..", "still.png");
  } else {
    throw new RoleAvatarError(`Avatar file not found: "${filePath}".`, "avatar_not_found", "Pass an existing .webp, .gif, .png, or .jpg file, or a saved library id like rin/2d-chibi.");
  }

  const targetInfo = await stat(target).catch(() => null);
  if (!targetInfo?.isFile()) {
    throw new RoleAvatarError(`No avatar image found in "${filePath}".`, "avatar_not_found");
  }
  if (targetInfo.size > ROLE_AVATAR_MAX_BYTES) {
    throw new RoleAvatarError(`Avatar file is too large (${Math.round(targetInfo.size / 1024)} KB; max ${Math.round(ROLE_AVATAR_MAX_BYTES / 1024)} KB).`, "avatar_too_large");
  }
  const buf = await readFile(target);
  const mime = mimeFromBuffer(buf);
  if (!mime) {
    throw new RoleAvatarError(`Unsupported image format for "${basename(target)}".`, "invalid_avatar", "Use a .webp, .gif, .png, or .jpg image.");
  }

  let stillDataUrl: string | null = null;
  let stillPath: string | null = null;
  if (stillCandidate && normalize(stillCandidate) !== normalize(target)) {
    const stillInfo = await stat(stillCandidate).catch(() => null);
    if (stillInfo?.isFile() && stillInfo.size <= ROLE_AVATAR_MAX_BYTES) {
      const stillBuf = await readFile(stillCandidate);
      const stillMime = mimeFromBuffer(stillBuf);
      if (stillMime) {
        stillDataUrl = toDataUrl(stillMime, stillBuf);
        stillPath = normalize(stillCandidate);
      }
    }
  }
  return { dataUrl: toDataUrl(mime, buf), stillDataUrl, path: target, stillPath };
}

const metaSchema = z.object({
  id: z.string().optional(),
  character: z.string().optional(),
  variant: z.string().optional(),
  label: z.string().optional(),
  style: z.string().optional(),
  animated: z.string().optional(),
  still: z.string().optional(),
});

async function scanLibraryRoot(rootDir: string, items: AvatarLibraryItem[], seen: Set<string>): Promise<void> {
  const characters = await readdir(rootDir, { withFileTypes: true }).catch(() => []);
  for (const charEntry of characters) {
    if (!charEntry.isDirectory()) continue;
    const charDir = join(rootDir, charEntry.name);
    const variants = await readdir(charDir, { withFileTypes: true }).catch(() => []);
    for (const varEntry of variants) {
      if (!varEntry.isDirectory() || items.length >= AVATAR_LIBRARY_MAX) continue;
      const varDir = join(charDir, varEntry.name);
      const metaPath = join(varDir, "meta.json");
      const rawMeta = await readFile(metaPath, "utf8").catch(() => null);
      if (!rawMeta) continue;
      let parsedMeta: z.infer<typeof metaSchema> = {};
      try {
        parsedMeta = metaSchema.parse(JSON.parse(rawMeta));
      } catch {
        continue;
      }
      const id = (parsedMeta.id ?? `${charEntry.name}/${varEntry.name}`).toLowerCase();
      if (seen.has(id)) continue;
      const animFile = join(varDir, parsedMeta.animated ?? "avatar.webp");
      const stillFile = join(varDir, parsedMeta.still ?? "still.png");
      const anim = await readImageFile(animFile).catch(() => null);
      if (!anim) continue;
      const still = await readImageFile(stillFile).catch(() => null);
      seen.add(id);
      items.push({
        id,
        character: parsedMeta.character ?? charEntry.name,
        variant: parsedMeta.variant ?? varEntry.name,
        label: parsedMeta.label ?? `${charEntry.name} · ${varEntry.name}`,
        style: parsedMeta.style ?? "",
        previewDataUrl: still?.dataUrl ?? anim.dataUrl,
        animatedDataUrl: anim.dataUrl,
        path: anim.path,
      });
    }
  }
}

export function createRoleAvatars(
  bb: BbPluginApi,
  options?: { extraLibraryRoots?: readonly string[]; httpAvatarBase?: string },
) {
  const kv = bb.storage.kv;
  const dataUrlCache = new Map<string, { mtimeMs: number; dataUrl: string }>();
  const binaryCache = new Map<string, { mtimeMs: number; mime: string; buf: Buffer }>();
  const httpAvatarBase = options?.httpAvatarBase;

  async function cachedBinary(filePath: string): Promise<{ mtimeMs: number; mime: string; buf: Buffer } | null> {
    const info = await stat(filePath).catch(() => null);
    if (!info?.isFile() || info.size > ROLE_AVATAR_MAX_BYTES) return null;
    const hit = binaryCache.get(filePath);
    if (hit && hit.mtimeMs === info.mtimeMs) return hit;
    const buf = await readFile(filePath);
    const mime = mimeFromBuffer(buf);
    if (!mime) return null;
    const entry = { mtimeMs: info.mtimeMs, mime, buf };
    binaryCache.set(filePath, entry);
    return entry;
  }

  async function cachedDataUrl(filePath: string): Promise<string | null> {
    const info = await stat(filePath).catch(() => null);
    if (!info?.isFile() || info.size > ROLE_AVATAR_MAX_BYTES) return null;
    const hit = dataUrlCache.get(filePath);
    if (hit && hit.mtimeMs === info.mtimeMs) return hit.dataUrl;
    const bin = await cachedBinary(filePath);
    if (!bin) return null;
    const dataUrl = toDataUrl(bin.mime, bin.buf);
    dataUrlCache.set(filePath, { mtimeMs: info.mtimeMs, dataUrl });
    return dataUrl;
  }

  function avatarHttpUrl(roleSlug: string, kind: "animated" | "still", mtimeMs: number, updatedAt: number): string {
    return `${httpAvatarBase}?role=${encodeURIComponent(roleSlug)}&kind=${kind}&v=${Math.trunc(mtimeMs)}-${updatedAt}`;
  }

  async function hydrateForList(roleSlug: string, pointer: StoredAvatarPointer): Promise<RoleAvatarRecord | null> {
    if (!httpAvatarBase) return hydrate(pointer);
    const src = await cachedBinary(pointer.sourcePath);
    if (!src) return null;
    const still = pointer.stillPath ? await cachedBinary(pointer.stillPath) : null;
    return {
      id: pointer.id,
      label: pointer.label,
      dataUrl: avatarHttpUrl(roleSlug, "animated", src.mtimeMs, pointer.updatedAt),
      stillDataUrl: still ? avatarHttpUrl(roleSlug, "still", still.mtimeMs, pointer.updatedAt) : null,
      sourcePath: pointer.sourcePath,
      updatedAt: pointer.updatedAt,
    };
  }

  async function readBinary(role: string, kind: "animated" | "still"): Promise<{ mime: string; buf: Buffer } | null> {
    const normalized = role.trim().toLocaleLowerCase();
    if (!normalized || normalized.length > 40) return null;
    const parsed = storedAvatarPointer.safeParse(await kv.get<unknown>(key(normalized)));
    if (!parsed.success) return null;
    const target = kind === "still" ? parsed.data.stillPath : parsed.data.sourcePath;
    if (!target) return null;
    const entry = await cachedBinary(target);
    return entry ? { mime: entry.mime, buf: entry.buf } : null;
  }

  async function hydrate(pointer: StoredAvatarPointer): Promise<RoleAvatarRecord | null> {
    const dataUrl = await cachedDataUrl(pointer.sourcePath);
    if (!dataUrl) return null;
    const stillDataUrl = pointer.stillPath ? await cachedDataUrl(pointer.stillPath) : null;
    return {
      id: pointer.id,
      label: pointer.label,
      dataUrl,
      stillDataUrl,
      sourcePath: pointer.sourcePath,
      updatedAt: pointer.updatedAt,
    };
  }

  async function listAll(): Promise<Record<string, RoleAvatarRecord>> {
    const keys = await kv.list(PREFIX);
    const entries = await Promise.all(
      keys.map(async (k) => {
        const parsed = storedAvatarPointer.safeParse(await kv.get<unknown>(k));
        if (!parsed.success) return null;
        const roleSlug = k.slice(PREFIX.length);
        const record = await hydrateForList(roleSlug, parsed.data);
        return record ? ([roleSlug, record] as const) : null;
      }),
    );
    return Object.fromEntries(entries.filter((entry): entry is readonly [string, RoleAvatarRecord] => entry !== null));
  }

  async function get(role: string): Promise<RoleAvatarRecord | null> {
    const parsed = storedAvatarPointer.safeParse(await kv.get<unknown>(key(role)));
    if (!parsed.success) return null;
    return hydrate(parsed.data);
  }

  async function listLibrary(): Promise<AvatarLibraryItem[]> {
    const items: AvatarLibraryItem[] = [];
    const seen = new Set<string>();
    const roots: string[] = [...(options?.extraLibraryRoots ?? [])];
    const dataDir = bb.server.experimental_dataDir;
    if (dataDir) {
      roots.push(join(dataDir, "avatars"));
      const storageDir = join(dataDir, "thread-storage");
      const threads = await readdir(storageDir, { withFileTypes: true }).catch(() => []);
      for (const entry of threads) {
        if (entry.isDirectory()) roots.push(join(storageDir, entry.name, "avatars"));
      }
    }
    for (const root of roots) {
      await scanLibraryRoot(root, items, seen);
    }
    return items.sort((a, b) => a.label.localeCompare(b.label));
  }

  async function listLibraryPreviews(): Promise<AvatarPreviewItem[]> {
    const items = await listLibrary();
    return items.map(({ id, label, previewDataUrl }) => ({ id, label, previewDataUrl }));
  }

  async function set(role: string, ref: string | null, labelOverride?: string): Promise<RoleAvatarRecord | null> {
    const trimmed = ref?.trim() ?? "";
    if (!trimmed || trimmed.toLowerCase() === "default" || trimmed.toLowerCase() === "none") {
      await kv.delete(key(role));
      bb.rpc.experimental_invalidate(["role-avatars"]);
      return null;
    }

    let pointer: StoredAvatarPointer;
    const dataMatch = DATA_URL.exec(trimmed);
    if (dataMatch) {
      const buf = Buffer.from(dataMatch[2], "base64");
      if (buf.length > ROLE_AVATAR_MAX_BYTES) {
        throw new RoleAvatarError("Uploaded avatar exceeds the 2 MB limit.", "avatar_too_large");
      }
      const mime = mimeFromBuffer(buf);
      if (!mime) {
        throw new RoleAvatarError("Uploaded data URL is not a valid image.", "invalid_avatar");
      }
      const dataDir = bb.server.experimental_dataDir;
      if (!dataDir) throw new RoleAvatarError("Server data directory unavailable.", "storage_unavailable");
      const uploadDir = join(dataDir, "role-avatars");
      await mkdir(uploadDir, { recursive: true });
      const slug = role.trim().toLocaleLowerCase().replace(/[^a-z0-9_-]+/g, "-") || "role";
      const filePath = join(uploadDir, `${slug}-${Date.now()}${extFromMime(mime)}`);
      await writeFile(filePath, buf);
      pointer = {
        id: "custom",
        label: labelOverride?.trim() || "Custom upload",
        sourcePath: filePath,
        stillPath: null,
        updatedAt: Date.now(),
      };
    } else if (LIBRARY_ID.test(trimmed)) {
      const library = await listLibrary();
      const found = library.find((item) => item.id === trimmed.toLowerCase());
      if (!found) {
        const available = library.map((item) => item.id).join(", ");
        throw new RoleAvatarError(
          `Avatar "${trimmed}" not found in the saved library.`,
          "avatar_not_found",
          available ? `Available library avatars: ${available}.` : "Pass an absolute path to a .webp, .gif, or .png file.",
        );
      }
      const loaded = await readImageFile(found.path);
      pointer = {
        id: found.id,
        label: labelOverride?.trim() || found.label,
        sourcePath: loaded.path,
        stillPath: loaded.stillPath,
        updatedAt: Date.now(),
      };
    } else if (isAbsolute(trimmed)) {
      const loaded = await readImageFile(trimmed);
      const base = basename(loaded.path, extname(loaded.path));
      pointer = {
        id: `file:${base}`,
        label: labelOverride?.trim() || base,
        sourcePath: loaded.path,
        stillPath: loaded.stillPath,
        updatedAt: Date.now(),
      };
    } else {
      throw new RoleAvatarError(
        `Invalid avatar "${trimmed}".`,
        "invalid_avatar",
        "Pass a saved library id (e.g. rin/2d-chibi), an absolute image path, or \"default\" to reset.",
      );
    }

    await kv.set(key(role), pointer);
    bb.rpc.experimental_invalidate(["role-avatars"]);
    return hydrate(pointer);
  }

  async function rename(from: string, to: string): Promise<void> {
    if (key(from) === key(to)) return;
    const current = await kv.get<unknown>(key(from));
    if (!current) return;
    await kv.set(key(to), current);
    await kv.delete(key(from));
    bb.rpc.experimental_invalidate(["role-avatars"]);
  }

  async function remove(role: string): Promise<void> {
    await kv.delete(key(role));
    bb.rpc.experimental_invalidate(["role-avatars"]);
  }

  return { listAll, get, readBinary, listLibrary, listLibraryPreviews, set, rename, remove };
}

export type RoleAvatars = ReturnType<typeof createRoleAvatars>;
