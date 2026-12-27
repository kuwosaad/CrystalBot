import { useBotProfiles } from "./bot-profile-app";
import { experimental_useRpcMutation as useRpcMutation } from "@get-bb/plugin-sdk/app";
import { BOT_COLOR_OPTIONS, botColorChoices } from "./bot-colors";
import { CHIEF_PAGE } from "./role-page-nav";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { useRoles } from "../interface/simple-mode-app";
import { botDefaultsContract, teamContract } from "../team/team";
import { useAsyncAction } from "../interface/ui-shared";

const accentFor = (color: string | null) =>
  !color ? null : color.startsWith("#") ? color : BOT_COLOR_OPTIONS.find((option) => option.id === color)?.swatch ?? null;

export function useChiefColor(): string | null {
  const query = useSharedNullRpcQuery(teamContract, "listRoles");
  return query.data?.find(role => role.isCoordinator)?.color ?? null;
}

/** Palette swatches, a custom hex picker, and Default. */
export function ColorRow({ name, label = name, value, busy, onChange }: {
  name: string;
  label?: string;
  value: string | null;
  busy: boolean;
  onChange: (color: string | null) => void;
}) {
  const hex = accentFor(value) ?? "#71717a";
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`Colour for ${label}`} data-color-row={name}>
      {botColorChoices(value).map((option) => {
        const selected = value === option.id;
        return (
          <button
            key={option.id}
            type="button"
            aria-label={option.label}
            aria-pressed={selected}
            title={option.label}
            disabled={busy}
            onClick={() => onChange(option.id)}
            className={`size-11 rounded-full outline-none transition-transform duration-100 hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait ${selected ? "ring-2 ring-foreground ring-offset-2 ring-offset-background" : ""}`}
            style={{ backgroundColor: option.swatch }}
          />
        );
      })}
      <label
        className={`relative flex size-11 cursor-pointer items-center justify-center overflow-hidden rounded-full ring-1 ring-border focus-within:ring-2 focus-within:ring-ring ${value?.startsWith("#") ? "ring-2 ring-foreground ring-offset-2 ring-offset-background" : ""}`}
        title="Custom colour"
        style={{ background: value?.startsWith("#") ? value : "conic-gradient(#ba5061, #916d0d, #3c804c, #0e807a, #3d76b0, #8264ae, #a85690, #ba5061)" }}
      >
        <span className="sr-only">Custom colour</span>
        <input
          type="color"
          value={hex}
          disabled={busy}
          onChange={(event) => onChange(event.target.value.toLowerCase())}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
          aria-label={`Custom colour for ${label}`}
        />
      </label>
      <button
        type="button"
        aria-pressed={value === null}
        disabled={busy || value === null}
        onClick={() => onChange(null)}
        className="ml-1 h-11 rounded-full px-2.5 text-xs text-muted-foreground ring-1 ring-border outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        Default
      </button>
    </div>
  );
}

/** The Colour section on a bot's page; works for roles and for the Chief. */
export function BotColorSection({ name }: { name: string }) {
  const roles = useRoles();
  const { displayName } = useBotProfiles();
  const chiefColor = useChiefColor();
  const setRole = useRpcMutation({ contract: botDefaultsContract, method: "updateBot" });
  const action = useAsyncAction<string | null>(null);
  const isChief = name === CHIEF_PAGE;
  if (!isChief && !roles.names.includes(name)) return null;
  const value = isChief ? chiefColor : roles.records.find((role) => role.name === name)?.color ?? null;

  const change = (color: string | null) => void action.run(
    () => setRole.mutate({ role: name, color }),
    (cause) => cause instanceof Error ? cause.message : "Couldn't change the colour.",
  );

  return (
    <section className="mt-6" id="colour" data-peek-section="colour" aria-label={`${displayName(name)}'s colour`}>
      <h2 className="mb-2 text-[13px] leading-[18px] font-medium text-muted-foreground">Colour</h2>
      <ColorRow name={name} label={displayName(name)} value={value} busy={action.busy || setRole.isPending} onChange={change} />
      {action.error && <p className="mt-1.5 text-xs text-destructive" role="alert">{action.error}</p>}
    </section>
  );
}
