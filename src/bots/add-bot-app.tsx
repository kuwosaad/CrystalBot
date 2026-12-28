import { labelFor } from "../routing/model-labels";
import { harnessAvailabilityContract } from "./role-chat";
import { PEEK_PATH, rememberPeekFrom } from "./role-page-nav";
import { useHotzTrial } from "../interface/hotz-trial-app";
import { roleAvatarsContract } from "./role-avatars-contract";
import {
  experimental_Icon as Icon,
  experimental_useProviders as useProviders,
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  useBbNavigate,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { AVATAR_COLOR_OPTIONS, StaticAskerAvatar, paletteForAgent } from "../appearance/avatar-motion";
import { useMotionLevel, usePanelEnterMotion } from "../appearance/motion";
import { ROLE_COLOR_PATTERN, ROLE_DESCRIPTION_MAX, ROLE_EYES, TEAM_NAME_MAX, botDefaultsContract, teamContract, type RoleEyes, type RoleExecution } from "../team/team";
import { SwitchTrack, useAsyncAction, useDialogModal } from "../interface/ui-shared";
import { ShowStepsSwitch } from "../chat/bot-steps-app";

const colors = AVATAR_COLOR_OPTIONS.map(({ id }) => id);
const eyeChoices = ROLE_EYES.filter((style) => style !== "focused");
const field = "min-h-11 sm:min-h-0 w-full min-w-0 rounded-xl border border-border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";
const label = "grid min-w-0 gap-1.5 text-[13px] font-medium";
const secondary = "min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 rounded-full px-3 py-1.5 text-sm text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";
const primary = "min-h-11 sm:min-h-0 rounded-full bg-foreground px-3 py-1.5 text-sm font-medium text-background outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40";

type ModelOption = Awaited<ReturnType<ReturnType<typeof useSdk>["providers"]["models"]>>["models"][number];

function BotExecutionFields({ projectId, providerId, model, onProvider, onModel }: {
  projectId: string | null;
  providerId: string;
  model: string;
  onProvider: (id: string) => void;
  onModel: (model: string) => void;
}) {
  const sdk = useSdk();
  const providers = useProviders();
  const availability = useRpcQuery({ contract: harnessAvailabilityContract, method: "installedHarnesses", input: null });
  const fallback = useRpcQuery({ contract: botDefaultsContract, method: "assignmentDefault", input: { projectId }, enabled: !providerId });
  const installed = providers.providers.filter((provider) =>
    providers.status === "ready" && !availability.error && provider.available !== false && availability.data?.ids.includes(provider.id));
  const available = installed.some((provider) => provider.id === providerId);
  const [retry, setRetry] = useState(0);
  const [catalog, setCatalog] = useState<{ providerId: string; models: ModelOption[]; error: boolean } | null>(null);

  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    const finish = (models: ModelOption[], error: boolean) => {
      if (!controller.signal.aborted) setCatalog({ providerId, models, error });
    };
    void sdk.providers.models({ providerId, ...(model ? { selectedModel: model } : {}), ...(projectId ? { projectId } : {}), signal: controller.signal })
      .then((result) => finish(result.models, Boolean(result.modelLoadError)))
      .catch(() => finish([], true));
    return () => controller.abort();
  }, [sdk, available, providerId, model, projectId, retry]);

  const current = available && catalog?.providerId === providerId ? catalog : null;
  const checking = providers.status === "loading" || (!availability.data && !availability.error);
  const missing = providerId && !available && !checking;
  const savedModel = model && !current?.models.some((option) => option.model === model);
  const defaultTask = fallback.data;
  return (
    <div className="grid grid-cols-2 gap-2">
      <label className={label}>
        Provider
        <select
          className={field}
          value={providerId}
          onChange={(event) => {
            setCatalog(null);
            onProvider(event.target.value);
          }}
        >
          <option value="">Automatic</option>
          {providerId && !available && <option value={providerId} disabled>{labelFor(providerId, null)}{missing ? " (unavailable)" : ""}</option>}
          {installed.map((provider) => <option key={provider.id} value={provider.id}>{provider.displayName}</option>)}
        </select>
      </label>
      <label className={label}>
        Model
        <select className={field} value={model} disabled={!available || (!model && !current?.models.length)} onChange={(event) => onModel(event.target.value)}>
          <option value="">{!available || current ? "Automatic" : "Loading models…"}</option>
          {savedModel && <option value={model} disabled>{labelFor(providerId, model)}{current && !current.error ? " (saved, not listed)" : ""}</option>}
          {current?.models.map((option) => <option key={option.id} value={option.model}>{option.displayName}</option>)}
        </select>
      </label>
      {!providerId && <p className="col-span-2 text-xs text-muted-foreground">
        {!defaultTask ? "Assigned tasks use your project’s default provider."
          : "problem" in defaultTask ? defaultTask.problem
          : defaultTask.model ? `Assigned tasks use ${labelFor(defaultTask.providerId, defaultTask.model)} (${defaultTask.reasoningLevel}).`
          : `Assigned tasks use your project’s default provider when it’s ready, otherwise ${providers.providers.find(({ id }) => id === defaultTask.providerId)?.displayName ?? labelFor(defaultTask.providerId, null)}.`} A project on another machine may use a different one. Chats use your composer settings.
      </p>}
      {(availability.error || providers.status === "error" || current?.error) ? (
        <p className="col-span-2 text-xs text-muted-foreground" role="status">
          {current?.error ? "Couldn’t load models." : "Couldn’t check installed providers."}
          {providers.status === "error" ? " Reopen settings to try again." : <button type="button" className={secondary} onClick={() => {
            if (current?.error) setRetry((count) => count + 1);
            else void availability.refetch();
          }}>Retry</button>}
        </p>
      ) : missing ? (
        <p className="col-span-2 text-xs text-muted-foreground" role="status">This provider isn’t available here. Choose another or use Automatic.</p>
      ) : checking && <p className="col-span-2 text-xs text-muted-foreground">Checking installed providers…</p>}
    </div>
  );
}

type TitanAvailability = { state: "ready" | "sharing-off" | "not-installed" | "disabled" };

// Titan's host helper (titan-memory assets/bb_memory.py Privacy) reads role:* titanPrivate
// live from bb.db to block capture/lookups and hide earlier memories until switched back on.
function TitanMemorySwitch({ enabled, onChange, status, loading }: {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  status?: TitanAvailability;
  loading?: boolean;
}) {
  const switchId = useId();
  const descId = useId();
  const motion = useMotionLevel();
  const animate = motion === "full";

  if (loading) {
    return <p className="text-xs text-muted-foreground">Checking memory…</p>;
  }
  if (status?.state === "not-installed") {
    return null; // Memory is a separate plugin, so say nothing to people who don't have it.
  }
  if (status?.state === "disabled") {
    return <p className="text-xs text-muted-foreground" data-titan-unavailable="">Memory is turned off in BB’s Plugins settings.</p>;
  }

  return (
    <div className="grid min-w-0 gap-1.5" data-titan-switch="">
      <div className="flex min-h-11 items-center justify-between gap-3 sm:min-h-8">
        <label htmlFor={switchId} className="cursor-pointer select-none text-[13px] font-medium text-foreground">
          Memory
        </label>
        <button
          id={switchId}
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-describedby={descId}
          onClick={() => onChange(!enabled)}
          className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-end gap-2 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50 sm:min-h-8"
        >
          <span aria-hidden="true" className="text-xs text-muted-foreground">{enabled ? "On" : "Off"}</span>
          <SwitchTrack on={enabled} animate={animate} />
        </button>
      </div>
      <div id={descId} className="grid gap-1 text-xs text-muted-foreground">
        {status?.state === "sharing-off" && (
          <p className="m-0" data-titan-sharing-off="">
            Memory sharing is currently off in the CrystalBot memory plugin settings.
          </p>
        )}
        <p className="m-0">
          When Memory is off, this bot can’t save or look up memories. Earlier memories stay hidden until you turn it back on.
        </p>
      </div>
    </div>
  );
}

export function BotDefaults({ role, expectedRoleId, execution, titanPrivate }: { role: string; expectedRoleId: string; execution?: RoleExecution; titanPrivate?: boolean }) {
  const update = useRpcMutation({ contract: botDefaultsContract, method: "updateBot" });
  const titan = useRpcQuery({ contract: botDefaultsContract, method: "titanStatus", input: null, enabled: titanPrivate !== undefined });
  const action = useAsyncAction("");
  const [draft, setDraft] = useState<RoleExecution | null>();
  const [privacy, setPrivacy] = useState<boolean>();
  const choice = draft === undefined ? execution : draft;
  const changed = choice?.providerId !== execution?.providerId || choice?.model !== execution?.model;
  const privacyChanged = privacy !== undefined && privacy !== titanPrivate;
  const dirty = changed || privacyChanged;
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!changed) setDraft(undefined);
    if (!privacyChanged) setPrivacy(undefined);
  }, [changed, draft, privacyChanged, privacy]);

  function cancel() {
    setSaved(false);
    setDraft(undefined);
    setPrivacy(undefined);
    action.setError("");
  }

  return (
    <fieldset className="grid min-w-0 gap-3 px-2 py-3" disabled={action.busy} onChange={() => { setSaved(false); action.setError(""); }}>
      <legend className="text-sm font-medium">Bot defaults</legend>
      <BotExecutionFields projectId={null} providerId={choice?.providerId ?? ""} model={choice?.model ?? ""}
        onProvider={(providerId) => setDraft(providerId ? { providerId } : null)}
        onModel={(model) => choice && setDraft(model ? { ...choice, model } : { providerId: choice.providerId })} />
      {titanPrivate !== undefined && <TitanMemorySwitch
        enabled={!(privacy ?? titanPrivate)}
        status={titan.data}
        loading={!titan.data && !titan.error}
        onChange={(nextEnabled) => {
          setSaved(false);
          action.setError("");
          setPrivacy(!nextEnabled);
        }}
      />}
      <ShowStepsSwitch role={role} />
      <p className="text-xs text-muted-foreground">Existing chats keep their model.</p>
      {saved && !dirty && <p role="status" className="text-xs text-muted-foreground">Settings saved</p>}
      {action.error && <p role="alert" className="text-xs text-destructive">{action.error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {choice && <button type="button" className={secondary} onClick={() => setDraft(null)}>Reset provider and model</button>}
        {dirty && <button type="button" className={secondary} onClick={cancel}>Cancel</button>}
        <button type="button" className={primary} disabled={!dirty} onClick={() => void action.run(async () => {
          await update.mutate({ role, expectedRoleId, ...(changed ? { execution: draft } : {}), ...(privacyChanged ? { titanPrivate: privacy } : {}) });
          setSaved(true);
        }, () => "Couldn’t save settings. Try again.")}>{action.busy ? "Saving…" : "Save settings"}</button>
      </div>
    </fieldset>
  );
}

export function AddBotSheet({ projectId, close, onNavigate }: {
  projectId: string | null;
  close: () => void;
  onNavigate: () => void;
}) {
  const navigate = useBbNavigate();
  const trial = useHotzTrial();
  const library = useRpcQuery({ contract: roleAvatarsContract, method: "listAvatarPreviews", input: null, enabled: trial });
  const setAvatar = useRpcMutation({ contract: roleAvatarsContract, method: "setRoleAvatar" });
  const [avatarId, setAvatarId] = useState<string | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const avatar = library.data?.find((item) => item.id === avatarId);
  const create = useRpcMutation({ contract: teamContract, method: "createAgent" });
  const titan = useRpcQuery({ contract: botDefaultsContract, method: "titanStatus", input: null });
  const dialog = useRef<HTMLDialogElement>(null);
  const motion = usePanelEnterMotion<HTMLDivElement>({ from: "bottom" });
  const nameInput = useRef<HTMLInputElement>(null);
  const action = useAsyncAction("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [eyes, setEyes] = useState<RoleEyes | undefined>();
  const [color, setColor] = useState("");
  const [providerId, setProviderId] = useState("");
  const [model, setModel] = useState("");
  const [titanPrivate, setTitanPrivate] = useState<boolean>();
  const [task, setTask] = useState("");
  const [partial, setPartial] = useState<{ name: string; error: string; threadId: string | null } | null>(null);

  useDialogModal(dialog, nameInput);

  function shuffle() {
    const shownName = name.trim() || "New bot";
    const current = paletteForAgent(shownName, false, color || undefined).mid;
    const nextColors = colors.filter((value) => paletteForAgent(shownName, false, value).mid !== current);
    const nextEyes = eyeChoices.filter((style) => style !== eyes);
    setColor(nextColors[Math.floor(Math.random() * nextColors.length)] ?? color);
    setEyes(nextEyes[Math.floor(Math.random() * nextEyes.length)] ?? eyes);
    setAvatarId(null);
  }

  function finish(threadId: string | null, role: string) {
    close();
    if (threadId) {
      navigate.toThread(threadId);
    } else {
      rememberPeekFrom(null);
      navigate.toPluginPanel(PEEK_PATH, { subPath: role });
    }
    onNavigate();
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || partial) return;
    await action.run(async () => {
      const result = await create.mutate({
        name: trimmedName,
        description: description.trim(),
        ...(eyes ? { eyes } : {}),
        ...(ROLE_COLOR_PATTERN.test(color) ? { color } : {}),
        ...(providerId ? { execution: { providerId, ...(model ? { model } : {}) } } : {}),
        ...(titanPrivate === undefined ? {} : { titanPrivate }),
        ...(task.trim() ? { firstTask: { prompt: task.trim(), ...(projectId ? { projectId } : {}) } } : {}),
      });
      const incomplete: string[] = result.firstTaskError ? ["We couldn’t confirm the first task started. Check chat history before trying again."] : [];
      if (trial && avatar) {
        try { await setAvatar.mutate({ role: result.role.name, ref: avatar.id, label: avatar.label }); }
        catch (cause) {
          incomplete.push(`The bot was created, but its avatar couldn't save. ${cause instanceof Error ? cause.message : "Change it in Bot settings."}`);
        }
      }
      if (incomplete.length) {
        setPartial({ name: result.role.name, threadId: result.threadId, error: incomplete.join(" ") });
      } else {
        finish(result.threadId, result.role.name);
      }
    }, (failure) => (failure instanceof Error && failure.message ? failure.message : "Couldn’t create the bot. Try again."));
  }

  const advancedFields = <>
    <div className="grid grid-cols-2 gap-2">
      <label className={label}>
        Eyes
        <select className={`${field} capitalize`} value={eyes ?? ""} onChange={(event) => setEyes(eyeChoices.find((style) => style === event.target.value))}>
          <option value="">Default</option>
          {eyeChoices.map((style) => <option key={style} value={style}>{style}</option>)}
        </select>
      </label>
      <label className={label}>
        Colour
        <select className={`${field} capitalize`} value={color} onChange={(event) => setColor(event.target.value)}>
          <option value="">Default</option>
          {AVATAR_COLOR_OPTIONS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
    </div>
    <BotExecutionFields
      projectId={projectId}
      providerId={providerId}
      model={model}
      onProvider={(id) => { setProviderId(id); setModel(""); }}
      onModel={setModel}
    />
    <TitanMemorySwitch
      enabled={!titanPrivate}
      status={titan.data}
      loading={!titan.data && !titan.error}
      onChange={(nextEnabled) => setTitanPrivate(!nextEnabled)}
    />
    <label className={label}>
      <span>First task <span className="font-normal text-muted-foreground">(optional)</span></span>
      <textarea className={`${field} min-h-[72px] resize-y`} value={task} maxLength={20000} placeholder="What should the bot start with?" onChange={(event) => setTask(event.target.value)} />
    </label>
    <p className="text-xs text-muted-foreground">Leave this blank to set up the role and skills first.</p>
  </>;

  return (
    <dialog
      ref={dialog}
      aria-labelledby="simple-add-bot-title"
      data-hotz-new-bot={trial ? "" : undefined}
      className="fixed inset-x-0 top-auto bottom-0 m-0 max-h-[90dvh] w-full max-w-none overflow-auto rounded-t-[22px] border border-border bg-background text-foreground shadow-lg backdrop:bg-black/35 sm:inset-0 sm:m-auto sm:h-fit sm:max-w-[420px] sm:rounded-[22px]"
      onCancel={(event) => {
        event.preventDefault();
        if (!action.busy) close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !action.busy) close();
      }}
    >
      <div ref={motion} className="p-4">
        <div className="mb-4 flex items-center gap-2.5">
          {!trial && <StaticAskerAvatar name={name.trim() || "New bot"} eyes={eyes} color={color || undefined} size={40} />}
          <h2 id="simple-add-bot-title" className="min-w-0 flex-1 text-base font-medium">New bot</h2>
          <button type="button" aria-label="Close new bot" className={secondary} disabled={create.isPending} onClick={close}>
            <Icon name="X" className="size-4" aria-hidden />
          </button>
        </div>
        {partial ? (
          <div className="grid gap-3">
            <p role="status" className="text-sm">{partial.name} was added to the roster.</p>
            <p className="text-sm text-muted-foreground">{partial.error}</p>
            {!partial.threadId && task.trim() && (
              <label className={label}>
                First task
                <textarea className={field} readOnly value={task} onFocus={(event) => event.target.select()} />
              </label>
            )}
            <button type="button" className={`${primary} justify-self-end`} onClick={() => finish(partial.threadId, partial.name)}>
              {partial.threadId ? "Done" : "Open bot settings"}
            </button>
          </div>
        ) : (
          <form className="grid gap-3" onSubmit={(event) => void save(event)}>
            <fieldset className="grid min-w-0 gap-3" disabled={create.isPending || setAvatar.isPending}>
              {trial && <div data-new-bot-hero="">
                <StaticAskerAvatar name={name.trim() || "New bot"} eyes={eyes} color={color || undefined} size={112} avatar={avatar?.previewDataUrl} avatarStill={avatar?.previewDataUrl} />
                <div className="flex flex-wrap justify-center gap-3" role="group" aria-label="Choose avatar">
                  {(libraryOpen ? library.data : library.data?.slice(0, 4))?.map((item) => <button key={item.id} type="button" aria-label={item.label} aria-pressed={avatarId === item.id} className="rounded-full p-1 outline-none aria-pressed:ring-2 aria-pressed:ring-foreground focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setAvatarId(item.id)}><img src={item.previewDataUrl} alt="" width={44} height={44} className="rounded-full" /></button>)}
                </div>
                <div className="flex flex-wrap justify-center gap-2">
                  <button type="button" className={secondary} onClick={() => setLibraryOpen(!libraryOpen)}>{libraryOpen ? "Fewer avatars" : "Avatar library"}</button>
                  <button type="button" className={secondary} onClick={shuffle}>Shuffle</button>
                </div>
                {library.error && <p className="text-xs text-muted-foreground" role="status">Couldn't load the avatar library. You can choose one later in Bot settings.</p>}
              </div>}
              <label className={label}>
                Name
                <input ref={nameInput} className={field} value={name} maxLength={TEAM_NAME_MAX} required placeholder="e.g. Editor" onChange={(event) => setName(event.target.value)} />
              </label>
              <label className={label}>
                {trial ? "What should this bot do?" : "Role"}
                {trial ? <textarea className={`${field} min-h-[116px] resize-y`} value={description} maxLength={ROLE_DESCRIPTION_MAX} placeholder="How would you like this bot to help?" onChange={(event) => setDescription(event.target.value)} /> : <input className={field} value={description} maxLength={ROLE_DESCRIPTION_MAX} placeholder="What does this bot do?" onChange={(event) => setDescription(event.target.value)} />}
              </label>
              {trial ? <details className="mt-2" data-new-bot-advanced="">
                <summary className="min-h-11 cursor-pointer py-2 text-base">Advanced</summary>
                {advancedFields}
              </details> : advancedFields}
            </fieldset>
            {action.error && <p className="text-sm text-destructive" role="alert">{action.error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className={secondary} disabled={create.isPending} onClick={close}>Cancel</button>
              <button type="submit" className={primary} disabled={create.isPending || setAvatar.isPending || !name.trim()}>{create.isPending || setAvatar.isPending ? "Creating…" : "Create bot"}</button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}
