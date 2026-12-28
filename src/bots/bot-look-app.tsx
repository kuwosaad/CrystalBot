import { useRoleAvatars } from "./role-avatars-app";
import { useBotProfiles } from "./bot-profile-app";
import { EYE_COLOR_PRESETS } from "../appearance/eye-colors";
import { experimental_useRpcMutation as useRpcMutation } from "@get-bb/plugin-sdk/app";
import { useRef, useState } from "react";
import { AgentAvatar, type AvatarMood } from "../appearance/avatar-motion";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { teamContract, botDefaultsContract, ROLE_SHAPES, type RoleEyes, type RoleShape } from "../team/team";

export function useChiefLook() {
  const query = useSharedNullRpcQuery(teamContract, "listRoles");
  return query.data?.find(role => role.isCoordinator) ?? { shape: null, eyes: null, eyeColor: null, color: null };
}

const EXPRESSIONS: readonly { eyes: RoleEyes | null; label: string }[] = [
  { eyes: null, label: "Automatic" },
  { eyes: "neutral", label: "Idle" },
  { eyes: "curious", label: "Curious" },
  { eyes: "sparkle", label: "Needs you" },
  { eyes: "happy", label: "Done" },
  { eyes: "loved", label: "Loved it" },
  { eyes: "sleepy", label: "Sleepy" },
  { eyes: "oops", label: "Oops" },
  { eyes: "wide", label: "Wide" },
  { eyes: "sideways", label: "Sideways" },
  { eyes: "wink", label: "Wink" },
];
const DOT = { color: "#94a3b8", label: "Preview", tone: "idle" as const };
const shapeLabel = (shape: string) => shape === "antenna" ? "Antenna bot" : shape[0].toUpperCase() + shape.slice(1);

export function BotLookSection({ name, shape, eyes, eyeColor, color }: {
  name: string; shape?: RoleShape | null; eyes?: RoleEyes | null; eyeColor?: string | null; color?: string | null;
}) {
  const { displayName } = useBotProfiles();
  const selectedEyes = eyes === "focused" ? "neutral" : eyes ?? null;
  const showNap = eyes == null;
  const customAvatar = useRoleAvatars().avatarFor(name);
  const mutation = useRpcMutation({ contract: botDefaultsContract, method: "updateBot" });
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<AvatarMood>("idle");
  const writes = useRef(Promise.resolve());
  const [customOpen, setCustomOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState<string | null>(null);
  function save(patch: { shape?: RoleShape; eyes?: RoleEyes | null; eyeColor?: string | null }) {
    setError(null);
    const write = writes.current.then(() => mutation.mutate({ role: name, ...patch }));
    writes.current = write.then(() => undefined, (cause) => {
      setError(cause instanceof Error ? cause.message : "Couldn't save this look.");
    });
    return writes.current;
  }
  const buttonClass = (active: boolean) => `flex min-h-20 min-w-16 flex-col items-center justify-center gap-1 rounded-xl border p-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${active ? "border-foreground/50 bg-accent font-medium" : "border-border hover:bg-accent/50"}`;
  const customEyeColor = customDraft ?? (eyeColor?.startsWith("#") ? eyeColor : "#7c3aed");
  return (
    <section className="mt-6 space-y-5" aria-label={`${displayName(name)}'s bot look`} data-bot-look={name}>
      <div>
        <h2 className="mb-2 text-[13px] font-medium text-muted-foreground">Shape</h2>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" role="group" aria-label="Shape">
          {ROLE_SHAPES.map((option) => <button key={option} type="button" disabled={mutation.isPending}
            aria-pressed={(shape ?? "round") === option} aria-label={shapeLabel(option)}
            className={buttonClass((shape ?? "round") === option)} onClick={() => void save({ shape: option })}>
            <AgentAvatar name={name} lead={name === "Chief"} dot={DOT} size={42} eyeColor={eyeColor} shape={option} eyes={eyes} color={color} />
            {shapeLabel(option)}
          </button>)}
        </div>
      </div>
      <div data-eye-color-picker="">
        <h2 className="mb-1 text-[13px] font-medium text-muted-foreground">Eye colour</h2>
        <p className="mb-2 text-xs text-muted-foreground">Auto keeps the eyes easy to see on each shell. Loved it hearts stay pink.</p>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5" role="group" aria-label="Eye colour">
          {[{ id: null, label: "Auto", color: null }, ...EYE_COLOR_PRESETS].map((option) => <button
            key={option.id ?? "auto"} type="button" disabled={mutation.isPending} aria-label={option.label}
            aria-pressed={(eyeColor ?? null) === option.id} className={buttonClass((eyeColor ?? null) === option.id)}
            onClick={() => void save({ eyeColor: option.id })}>
            <AgentAvatar name={name} lead={name === "Chief"} dot={DOT} size={42} shape={shape} eyes="neutral" color={color} eyeColor={option.id} />
            <span className="flex items-center gap-1.5"><span aria-hidden="true" className="size-2 rounded-full ring-1 ring-foreground/20" style={{ background: option.color ?? "linear-gradient(90deg,#1b181d 50%,#f4f5fb 50%)" }} />{option.label}</span>
          </button>)}
          <button type="button" aria-label="Custom" aria-pressed={Boolean(eyeColor?.startsWith("#"))}
            className={buttonClass(Boolean(eyeColor?.startsWith("#")))} onClick={() => setCustomOpen(true)}>
            <AgentAvatar name={name} lead={name === "Chief"} dot={DOT} size={42} shape={shape} eyes="neutral" color={color} eyeColor={customEyeColor} />
            <span>Custom</span>
          </button>
        </div>
        {customOpen && <div data-custom-eye-editor="" role="group" aria-label="Custom eye colour" className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-border p-3">
          <AgentAvatar name={name} lead={name === "Chief"} dot={DOT} size={42} shape={shape} eyes="neutral" color={color} eyeColor={customEyeColor} />
          <label className="flex items-center gap-2 text-xs">Custom eye colour
            <input type="color" aria-label={`Custom eye colour for ${displayName(name)}`} value={customEyeColor}
              onChange={(event) => setCustomDraft(event.target.value.toLowerCase())} className="size-11 cursor-pointer rounded border border-border" />
            <span>{customEyeColor}</span>
          </label>
          <button type="button" className="min-h-11 rounded-lg bg-foreground px-3 text-xs text-background"
            onClick={() => { setCustomOpen(false); void save({ eyeColor: customEyeColor }); }}>Save eye colour</button>
          <button type="button" className="min-h-11 rounded-lg px-3 text-xs hover:bg-accent"
            onClick={() => { setCustomOpen(false); setCustomDraft(null); }}>Cancel</button>
        </div>}
      </div>
      <div>
        <h2 className="mb-1 text-[13px] font-medium text-muted-foreground">Resting expression</h2>
        <p className="mb-2 text-xs text-muted-foreground">Automatic lets your bot focus while working, smile after success and doze when idle.{" "}
          Pick another face to change only how it rests.</p>
        {customAvatar && <p className="mb-2 text-xs font-medium">Your custom image stays as it is. To see these expressions, switch back to the bot in Change avatar.</p>}
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" role="group" aria-label="Resting expression">
          {EXPRESSIONS.map((option) => {
            const selected = selectedEyes === option.eyes;
            return <button key={option.label} type="button" disabled={mutation.isPending}
              aria-label={option.label} aria-pressed={selected}
              className={buttonClass(selected)} onClick={() => {
                setPreview("idle");
                if (!selected) void save({ eyes: option.eyes });
              }}>
              {option.eyes === null ? (
                <svg aria-hidden="true" width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 12a9 9 0 0 1 15-6.7L21 8m0-5v5h-5M21 12a9 9 0 0 1-15 6.7L3 16m0 5v-5h5" />
                  <path d="M9 10v1m6-1v1m-6 3q3 3 6 0" />
                </svg>
              ) : <AgentAvatar name={name} lead={name === "Chief"} dot={DOT} size={42} eyeColor={eyeColor} shape={shape} eyes={option.eyes} color={color} />}
              {option.label}
            </button>;
          })}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border p-3" data-mood-preview="">
        <AgentAvatar name={name} lead={name === "Chief"} dot={DOT} size={72} eyeColor={eyeColor} shape={shape} eyes={eyes} color={color}
          moodOverride={preview} expression={preview === "idle" && showNap ? "nap" : undefined} />
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">Preview a mood
          <select aria-label="Preview a mood" className="min-h-11 rounded-lg border border-border bg-background px-3 text-sm text-foreground"
            value={preview} onChange={(event) => setPreview(event.target.value as AvatarMood)}>
            <option value="idle">{showNap ? "Asleep" : "Idle"}</option><option value="working">Working</option>
            <option value="waiting">Needs you</option><option value="done">Done</option><option value="error">Oops</option>
          </select>
        </label>
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </section>
  );
}
