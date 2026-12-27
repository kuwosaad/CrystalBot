import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

/** Shared by the server (role-avatars.ts) and frontend; no Node APIs here. */

export const ROLE_AVATAR_MAX_BYTES = 2 * 1024 * 1024;
export const AVATAR_LIBRARY_MAX = 60;

export const roleAvatarRecord = z.object({
  id: z.string(),
  label: z.string(),
  /** Data URL (image/webp, image/gif, image/png, image/jpeg) rendered in the avatar slot. */
  dataUrl: z.string(),
  /** Optional static still frame data URL used when reduced motion / animations off. */
  stillDataUrl: z.string().nullable(),
  /** Optional original file or library path on the server machine. */
  sourcePath: z.string().nullable(),
  updatedAt: z.number(),
}).strict();
export type RoleAvatarRecord = z.infer<typeof roleAvatarRecord>;

export const avatarLibraryItem = z.object({
  id: z.string(),
  label: z.string(),
  style: z.string(),
  character: z.string(),
  variant: z.string(),
  previewDataUrl: z.string(),
  animatedDataUrl: z.string(),
  path: z.string(),
}).strict();
export type AvatarLibraryItem = z.infer<typeof avatarLibraryItem>;

export const avatarPreviewItem = avatarLibraryItem.pick({ id: true, label: true, previewDataUrl: true }).strict();
export type AvatarPreviewItem = z.infer<typeof avatarPreviewItem>;

const roleName = z.string().min(1).max(40);

export const roleAvatarsContract = defineRpcContract({
  listRoleAvatars: {
    input: z.null(),
    output: z.record(z.string(), roleAvatarRecord),
    tags: () => ["role-avatars"],
  },
  listAvatarLibrary: {
    input: z.null(),
    output: z.array(avatarLibraryItem).max(AVATAR_LIBRARY_MAX),
    tags: () => ["role-avatars", "avatar-library"],
  },
  listAvatarPreviews: {
    input: z.null(),
    output: z.array(avatarPreviewItem).max(AVATAR_LIBRARY_MAX),
    tags: () => ["role-avatars", "avatar-library"],
  },
  setRoleAvatar: {
    input: z.object({
      role: roleName,
      /** Library id (e.g. "rin/2d-chibi"), absolute file path, data:image/... URL, or null/"default" to reset. */
      ref: z.string().max(3_000_000).nullable(),
      label: z.string().max(80).optional(),
    }).strict(),
    output: roleAvatarRecord.nullable(),
  },
});
