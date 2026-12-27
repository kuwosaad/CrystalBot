import {
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useMemo, useRef, useState } from "react";
import { AgentAvatar } from "../appearance/avatar-motion";
import { roleAvatarsContract, type RoleAvatarRecord } from "./role-avatars-contract";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import type { RoleEyes, RoleShape } from "../team/team";
import { useAsyncAction } from "../interface/ui-shared";

/** Reads all custom role avatars and exposes a lookup by role name. */
export function useRoleAvatars() {
  const query = useSharedNullRpcQuery(roleAvatarsContract, "listRoleAvatars");
  const map = query.data ?? {};
  const avatarFor = useCallback(
    (name: string | null | undefined): RoleAvatarRecord | null => {
      if (!name) return null;
      return map[name.trim().toLocaleLowerCase()] ?? null;
    },
    [map],
  );
  return useMemo(() => ({ map, avatarFor, loaded: query.data !== undefined }), [map, avatarFor, query.data]);
}

const PREVIEW_DOT = { color: "#9ca3af", label: "Preview", tone: "idle" as const };

/**
 * Compact avatar picker for a role's peek page: pick from the saved character
 * library, upload an image with live preview, or reset to the default bot.
 */
export function RoleAvatarPicker({
  role,
  eyes,
  shape,
  eyeColor,
  color,
}: {
  role: string;
  eyes?: RoleEyes | null;
  shape?: RoleShape | null;
  eyeColor?: string | null;
  color?: string | null;
}) {
  const avatars = useRoleAvatars();
  const current = avatars.avatarFor(role);
  const library = useRpcQuery({ contract: roleAvatarsContract, method: "listAvatarLibrary", input: null });
  const setAvatar = useRpcMutation({ contract: roleAvatarsContract, method: "setRoleAvatar" });
  const [uploadPreview, setUploadPreview] = useState<{ dataUrl: string; label: string } | null>(null);
  const action = useAsyncAction<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const items = library.data ?? [];
  const tileClass = (active: boolean) => `flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-left text-xs transition ${
    active
      ? "border-foreground/50 bg-accent/70 font-medium text-foreground"
      : "border-border/80 text-muted-foreground hover:border-foreground/30 hover:bg-accent/40 hover:text-foreground"
  }`;

  const handleSelect = (ref: string | null, label?: string) => void action.run(async () => {
    await setAvatar.mutate({ role, ref, ...(label ? { label } : {}) });
    setUploadPreview(null);
  }, (err) => (err instanceof Error ? err.message : "Could not update avatar."));

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      action.setError("Image must be under 2 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        action.setError(null);
        setUploadPreview({ dataUrl: reader.result, label: file.name.replace(/\.[^.]+$/, "") });
      }
    };
    reader.readAsDataURL(file);
  };

  return (
    <section className="mt-6" aria-label="Avatar library" data-role-avatar-picker={role}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Avatar</h2>
        <div className="flex items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept="image/webp,image/gif,image/png,image/jpeg"
            className="hidden"
            onChange={handleFileChange}
          />
          <button
            type="button"
            disabled={setAvatar.isPending}
            onClick={() => fileRef.current?.click()}
            className="inline-flex h-7 items-center rounded-full border border-border px-2.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            Upload character
          </button>
        </div>
      </div>

      {uploadPreview && (
        <div className="mb-3 flex items-center gap-3 rounded-xl border border-border bg-muted/40 p-3">
          <AgentAvatar name={role} dot={PREVIEW_DOT} size={44} avatar={uploadPreview.dataUrl} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium">{uploadPreview.label}</div>
            <div className="text-xs text-muted-foreground">Preview before saving</div>
          </div>
          <button
            type="button"
            disabled={setAvatar.isPending}
            onClick={() => void handleSelect(uploadPreview.dataUrl, uploadPreview.label)}
            className="inline-flex h-7 items-center rounded-full bg-foreground px-3 text-xs font-medium text-background hover:opacity-90 disabled:opacity-50"
          >
            Save
          </button>
          <button
            type="button"
            disabled={setAvatar.isPending}
            onClick={() => setUploadPreview(null)}
            className="inline-flex h-7 items-center rounded-full px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            Cancel
          </button>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={action.busy || setAvatar.isPending}
          onClick={() => handleSelect(null)}
          aria-pressed={!current}
          className={tileClass(!current)}
        >
          <AgentAvatar name={role} dot={PREVIEW_DOT} size={28} lead={role === "Chief"} eyeColor={eyeColor} shape={shape} eyes={eyes ?? null} color={color ?? null} motionOverride="off" />
          <span>Default bot</span>
        </button>

        {items.map((item) => {
          const active = current?.id === item.id;
          return (
            <button
              key={item.id}
              type="button"
              disabled={action.busy || setAvatar.isPending}
              onClick={() => handleSelect(item.id, item.label)}
              aria-pressed={active}
              title={item.style || item.label}
              className={tileClass(active)}
            >
              <AgentAvatar
                name={role}
                dot={PREVIEW_DOT}
                size={28}
                avatar={active ? item.animatedDataUrl : item.previewDataUrl}
                avatarStill={item.previewDataUrl}
                motionOverride={active ? "full" : "off"}
              />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {action.error && <p className="mt-2 text-xs text-destructive">{action.error}</p>}
    </section>
  );
}
