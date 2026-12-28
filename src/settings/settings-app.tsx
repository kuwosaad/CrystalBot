import { experimental_useRpcMutation as useMutation, experimental_useRpcQuery as useQuery, useBbNavigate, useSettings, type PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import { useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { choices, type Choice } from "../../plugins/liquid-glass/choices";
import { focusPreferenceAttribute, focusPreferenceEvent } from "../../plugins/focus-layout/preference";
import { useMotionLevel } from "../appearance/motion";
import { WallpaperSettings } from "../appearance/wallpaper-app";
import { BotDefaults } from "../bots/add-bot-app";
import { useBotProfiles } from "../bots/bot-profile-app";
import { PEEK_PATH } from "../bots/role-page-path";
import { ShowStepsSwitch } from "../chat/bot-steps-app";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { SwitchTrack } from "../interface/ui-shared";
import { roleIdentity } from "../team/team";
import { glassDependencies, glassGroups } from "./glass-groups";
import { commonKeys, commonSettings, CRYSTALBOT_SETTINGS_PATH, crystalBotSettingsContract as contract } from "./preferences";

const quiet = "inline-flex min-h-11 items-center justify-center rounded-full px-3 text-sm font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";
const summary = "flex min-h-11 cursor-pointer items-center gap-2 rounded-[14px] px-3 text-sm font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";
const hint = "m-0 text-sm text-muted-foreground";
const card = "min-w-0 rounded-[20px] bg-background px-3 py-2 ring-[0.5px] ring-foreground/10";

function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  return <details className="group">
    <summary className={summary}>
      <span aria-hidden="true" className="group-open:rotate-90">›</span>
      {title}
    </summary>
    <div className="px-3 pb-3">{children}</div>
  </details>;
}

function Toggle({ label, description, checked, save, paused }: {
  label: string; description: string; checked: boolean; save: (value: boolean) => Promise<unknown>; paused?: string;
}) {
  const id = useId();
  const motion = useMotionLevel();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  async function toggle() {
    if (saving || paused) return;
    setSaving(true);
    setFailed(false);
    try { await save(!checked); }
    catch { setFailed(true); }
    finally { setSaving(false); }
  }
  return <div className="border-b border-border/60 py-2 last:border-b-0">
    <div className="flex min-h-11 min-w-0 items-start justify-between gap-3">
      <div className="min-w-0 self-center">
        <label id={id} htmlFor={id + "-switch"} className="cursor-pointer text-sm font-medium">{label}</label>
        <p id={id + "-description"} className={hint}>{description}{paused && <> {paused}</>}</p>
      </div>
      <button id={id + "-switch"} type="button" role="switch" aria-labelledby={id} aria-describedby={id + "-description"}
        aria-checked={checked} aria-busy={saving || undefined} aria-disabled={!!paused || saving || undefined}
        className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none aria-disabled:cursor-default aria-disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => void toggle()}>
        <SwitchTrack on={checked} animate={motion === "full"} />
      </button>
    </div>
    {failed && <p role="alert" className="m-0 text-sm text-destructive">Couldn’t save {label}. Try again.</p>}
  </div>;
}

function SettingsError({ retry }: { retry: () => Promise<void> }) {
  return <div role="alert" className="py-2 text-sm text-destructive">Couldn’t load these settings.
    <button type="button" className={quiet} onClick={() => void retry()}>Try again</button>
  </div>;
}

function GlassControls() {
  const { values } = useSettings();
  const paint = useSharedNullRpcQuery(contract, "glassPaint");
  const options = useQuery({ contract, method: "glassOptions", input: null });
  const master = useMutation({ contract, method: "setGlassMaster" });
  const choice = useMutation({ contract, method: "setGlassChoice" });
  if (options.error || paint.error) return <SettingsError retry={async () => { await Promise.all([options.refetch(), paint.refetch()]); }} />;
  if (!values || !options.data || !paint.data) return <p className={hint} role="status">Loading Glass settings…</p>;
  const { mode, choices: saved } = options.data;
  if (mode === "disabled") return <p className="py-3 text-sm text-muted-foreground">Glass is off in BB’s installed plugins. Enable the Glass companion there to adjust its effects.</p>;
  const enabled = mode === "bundled" ? values.liquidGlass === true : paint.data.companionOn;
  const isOn = (key: Choice) => saved[key] ?? (mode === "bundled");
  return <>
    <Toggle label="Glass" description="Use translucent surfaces in CrystalBot. Turning Glass off keeps your individual choices."
      checked={enabled} save={async (next) => { await master.mutate({ mode, enabled: next }); await paint.refetch(); }} />
    <Disclosure title="Choose where Glass appears">
      {glassGroups.map(group => <Disclosure key={group.title} title={group.title}>
        {(Object.entries(group.controls) as [Choice, string][]).map(([key, description]) => {
          const missing = glassDependencies[key]?.filter(parent => !isOn(parent));
          const paused = !enabled ? "Paused while Glass is off."
            : missing?.length ? `Turn on ${missing.map(parent => choices[parent]).join(" and ")} first.`
            : key === "reflections" && values.animations === false ? "Turn on Sidebar animations first." : undefined;
          return <Toggle key={key} label={choices[key]} description={description} checked={isOn(key)} paused={paused}
            save={async next => { await choice.mutate({ mode, key, enabled: next }); await options.refetch(); }} />;
        })}
      </Disclosure>)}
    </Disclosure>
  </>;
}

const focusRoot = () => document.getElementById("focus-layout");
function readFocus() {
  const root = focusRoot();
  return root?.getAttribute(focusPreferenceAttribute) ?? (root ? "shortcut" : null);
}
function subscribeFocus(notify: () => void) {
  let previous = readFocus();
  const sync = () => {
    const next = readFocus();
    if (next === previous) return;
    previous = next;
    notify();
  };
  const state = new MutationObserver(sync);
  const watchRoot = () => {
    state.disconnect();
    const root = focusRoot();
    if (root) state.observe(root, { attributes: true, attributeFilter: [focusPreferenceAttribute] });
    sync();
  };
  const mount = new MutationObserver(watchRoot);
  mount.observe(document.body, { childList: true });
  watchRoot();
  return () => { mount.disconnect(); state.disconnect(); };
}
function FocusControls() {
  const focus = useSyncExternalStore(subscribeFocus, readFocus);
  if (focus === null) return null;
  if (focus === "shortcut") return <p className={hint}>
    <span className="pointer-coarse:hidden">Switch Focus layout with <kbd>Ctrl</kbd> or <kbd>⌘</kbd> + <kbd>Shift</kbd> + <kbd>F</kbd>.</span>
    <span className="hidden pointer-coarse:inline">Focus is managed by the installed Focus Layout plugin.</span>
  </p>;
  return <Toggle label="Focus layout" description="Use a slim bot dock and center the conversation on this device."
    checked={focus === "true"} save={async enabled => {
      focusRoot()?.dispatchEvent(new CustomEvent(focusPreferenceEvent, { detail: enabled }));
      if (readFocus() !== String(enabled)) throw new Error("Focus layout is unavailable.");
    }} />;
}

function CommonControls() {
  const { values, isLoading } = useSettings();
  const preference = useMutation({ contract, method: "setCommonPreference" });
  const navigate = useBbNavigate();
  return <>
    <GlassControls />
    {values ? commonKeys.filter(key => key !== "autoCompactBotChats").map(key => (
      <Toggle key={key} {...commonSettings[key]} checked={values[key] === true} save={enabled => preference.mutate({ key, enabled })} />
    )) : <p className={hint} role="status">{isLoading ? "Loading preferences…" : "Preferences are unavailable. Reopen settings to try again."}</p>}
    <FocusControls />
    <Disclosure title="Advanced">
      {values && <Toggle {...commonSettings.autoCompactBotChats} checked={values.autoCompactBotChats === true}
        save={enabled => preference.mutate({ key: "autoCompactBotChats", enabled })} />}
      <button type="button" className={quiet} onClick={() => navigate.experimental_toSettings()}>Open BB plugin configuration</button>
    </Disclosure>
  </>;
}

function BotControls() {
  const { data, displayName, error } = useBotProfiles();
  const navigate = useBbNavigate();
  const field = useId();
  const [selected, select] = useState("Chief");
  const bots = data?.filter(role => !role.profileOnly && !role.isCoordinator && role.name !== "Chief") ?? [];
  const role = bots.find(bot => bot.name === selected);
  const name = role?.name ?? "Chief";
  if (!data) return <p className="py-3 text-sm text-muted-foreground" role="status">{error ? "Couldn’t load bots. Reopen settings to try again." : "Loading bots…"}</p>;
  return <div className="grid min-w-0 gap-3 px-2 py-3">
    <label htmlFor={field} className="text-sm font-medium">Choose a bot</label>
    <select id={field} className="min-h-11 w-full min-w-0 rounded-xl border border-border bg-background px-3 text-base focus-visible:ring-2 focus-visible:ring-ring"
      value={name} onChange={event => select(event.target.value)}>
      <option value="Chief">{displayName("Chief")}</option>
      {bots.map(bot => {
        const id = roleIdentity(bot);
        return <option key={id} value={bot.name}>{displayName(bot.name)}</option>;
      })}
    </select>
    <fieldset key={role ? roleIdentity(role) : name} className="m-0 grid min-w-0 gap-3 border-0 p-0">
      <legend className="mb-2 break-words text-sm font-semibold">Settings for {displayName(name)}</legend>
      {role ? <BotDefaults role={name} expectedRoleId={roleIdentity(role)} execution={role.execution} />
        : <ShowStepsSwitch role="Chief" />}
      <WallpaperSettings name={name} />
      <button type="button" className={`${quiet} justify-self-start`} onClick={() => navigate.toPluginPanel(PEEK_PATH, { subPath: name })}>
        {name === "Chief" ? "Chief profile and automatic approvals" : `Open ${displayName(name)}’s Bot settings`}
      </button>
    </fieldset>
  </div>;
}

export function CrystalBotSettings() {
  const prefix = useId();
  const jumps = useRef<HTMLElement>(null);
  const headings = useRef<Record<string, HTMLHeadingElement | null>>({});
  const headingId = (id: string) => `${prefix}-${id}`;
  const sections = [
    { id: "general", title: "General", component: CommonControls },
    { id: "bots", title: "Bots", component: BotControls },
  ];
  return <section data-crystalbot-settings="" aria-labelledby={headingId("title")} tabIndex={0}
    className="w-full min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-y-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
    <div data-classic-profile="" className="mx-auto w-full min-w-0 max-w-[640px] space-y-4 px-4 pb-[calc(80px+env(safe-area-inset-bottom))] text-foreground md:pb-4">
      <h1 id={headingId("title")} className="sr-only">CrystalBot settings</h1>
      <nav ref={jumps} data-settings-jumps="" aria-label="Settings sections" className="sticky top-0 z-10 -mx-1 flex flex-wrap gap-2 rounded-[20px] bg-background px-2 py-2">
        {sections.map(({ id, title }) => <button key={id} type="button" className={`${quiet} bg-background ring-1 ring-border`} onClick={() => {
          const heading = headings.current[id];
          if (!heading) return;
          heading.style.scrollMarginBlockStart = `${(jumps.current?.offsetHeight ?? 0) + 12}px`;
          heading.focus({ preventScroll: true });
          heading.scrollIntoView?.({ block: "start" });
        }}>{title}</button>)}
      </nav>
      {sections.map(({ id, title, component: Section }) => <section key={id} aria-labelledby={headingId(id)} className={card} data-bot-settings="">
        <h2 ref={heading => { headings.current[id] = heading; }} id={headingId(id)} tabIndex={-1} className="m-0 scroll-mt-4 rounded-xl px-2 py-1 text-base font-semibold focus-visible:ring-2 focus-visible:ring-ring">{title}</h2>
        <Section />
      </section>)}
    </div>
  </section>;
}

export function OpenCrystalBotSettings() {
  const navigate = useBbNavigate();
  return <button type="button" className={`${quiet} bg-foreground text-background hover:bg-foreground/90`}
    onClick={() => navigate.toPluginPanel(CRYSTALBOT_SETTINGS_PATH)}>Open CrystalBot settings</button>;
}

export function registerCrystalBotSettings(app: PluginAppBuilder) {
  app.slots.navPanel({ id: CRYSTALBOT_SETTINGS_PATH, path: CRYSTALBOT_SETTINGS_PATH, title: "CrystalBot settings",
    icon: "Settings", experimental_hideFromNavigation: true, component: CrystalBotSettings });
  app.slots.settingsSection({ id: "crystalbot-settings", title: "CrystalBot settings", component: OpenCrystalBotSettings });
}
