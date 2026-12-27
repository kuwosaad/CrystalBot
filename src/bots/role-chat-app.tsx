import {
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_useProviders as useProviders,
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useComposers,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { useLayoutEffect, useRef, useState } from "react";
import { BOT_COLOR_OPTIONS } from "./bot-colors";
import { HarnessLogo } from "../routing/harness-logos";
import { AgentAvatar } from "../appearance/avatar-motion";
import { useRoleAvatars } from "./role-avatars-app";
import { useWallpaper } from "../appearance/wallpaper-app";
import { wallpaperStyle } from "../appearance/wallpaper-style";
import { agentFromSubPath, PEEK_PANEL_PATH } from "../interface/agent-peek-app";
import { harnessAvailabilityContract, ROLE_CHAT_PATH, roleChatContract } from "./role-chat";
import { LearningCard } from "../memory/learning-card-app";
import { learningContract } from "../memory/learning-contract";
import { preferredPermissionMode, type PermissionMode } from "../routing/provider-permission";
import { useRoles } from "../interface/simple-mode-app";
import type { RoleRecord } from "../team/team";

// BB URL-encodes each panel segment. /new also escapes its own IDs so a slash
// inside a bot or provider name never becomes a route separator.
function quickChatId(segment: string | undefined) {
  if (!segment) return undefined;
  try {
    return decodeURIComponent(decodeURIComponent(segment));
  } catch {
    return undefined;
  }
}

export function RoleChatPage({ subPath }: PluginNavPanelProps) {
  const roles = useRoles();
  // "<name>/main" is the main chat. A plain name or "<name>/new/<provider>" starts a task.
  const [bot, route, provider] = subPath.split("/");
  const name = route === "new" ? quickChatId(bot) : agentFromSubPath(subPath, roles.names);
  const role = roles.records.find((record) => record.name === name)
    ?? (name === "Chief" ? roles.chiefProfile : undefined);
  if (!roles.loaded || !role) {
    return <p className="p-5 text-sm text-muted-foreground">{roles.loaded ? "This bot couldn’t be found." : "Loading bot…"}</p>;
  }
  const kind = route === "main" ? "main" : "task";
  return <RoleChatDraft key={subPath} role={role} kind={kind} quick={route === "new"} provider={quickChatId(provider)} />;
}

/** bb's own logo for the harness when it has one; the drawn mark otherwise. */
function ProviderMark({ provider }: { provider: { id: string; displayName: string; logoUrl?: string | null } }) {
  const [failed, setFailed] = useState(false);
  if (provider.logoUrl && !failed) {
    return <span data-harness-logo="bb" className="flex size-11 items-center justify-center overflow-hidden rounded-xl bg-white/90 p-1.5">
      <img src={provider.logoUrl} alt="" className="size-full object-contain" onError={() => setFailed(true)} />
    </span>;
  }
  return <HarnessLogo id={provider.id} label={provider.displayName} className="size-11" />;
}

function RoleChatDraft({ role, kind, quick, provider }: { role: RoleRecord; kind: "main" | "task"; quick: boolean; provider?: string }) {
  const navigate = useBbNavigate();
  const label = role.displayName ?? role.name;
  const draftKey =
    `hotz:role-chat:${encodeURIComponent(role.name)}`;
  const composer = useComposers().find((item) => item.scope.kind === "new-thread"
    && (item.key.includes(draftKey) || item.key.includes(encodeURIComponent(draftKey))));
  const learning = useRpcQuery({
    contract: learningContract, method: "getRoleLearning", input: { role: role.name }, enabled: role.learning === true,
  });
  const { projects } = useSidebarThreads();
  const { providers, status } = useProviders();
  const start = useRpcMutation({ contract: roleChatContract, method: "startRoleChat" });
  const [providerId, setProviderId] = useState(role.execution?.providerId);
  const [choosing, setChoosing] = useState<boolean | null>(quick ? null : true);
  // A send that didn't go through. The composer keeps the draft because onSubmit throws.
  const [notSent, setNotSent] = useState<{ message: string; existingMain?: string } | null>(null);
  // The app list calls every registered harness available; ask the machine which ones it can run.
  const availability = useRpcQuery({ contract: harnessAvailabilityContract, method: "installedHarnesses", input: null });
  const machine = availability.data;
  // Nothing is selectable until the machine confirms what it can run (loading, or the check failed).
  const checking = !machine;
  const isMissing = (provider: (typeof providers)[number]) => provider.available === false || (!!machine && !machine.ids.includes(provider.id));
  const isInstalled = (provider: (typeof providers)[number]) => !checking && !isMissing(provider);
  // Only an installed harness can be chosen, even if it is the bot's saved default.
  const selected = providers.find((provider) => provider.id === providerId && isInstalled(provider));
  // Changing a seed after mount resets even choices the user already made.
  const [initialMode, setInitialMode] = useState<PermissionMode>();
  function openDraft(harness: (typeof providers)[number]) {
    setProviderId(harness.id);
    setInitialMode(preferredPermissionMode(harness.id, harness.capabilities.permissionModes));
    setChoosing(false);
  }
  const [hint, setHint] = useState<string | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const wallpaper = useWallpaper(role.name, page, "draft").data?.wallpaper;
  const custom = useRoleAvatars().avatarFor(role.name);
  const accent = BOT_COLOR_OPTIONS.find((option) => option.id === role.color)?.swatch ?? "var(--ring)";
  const button = "min-h-11 sm:min-h-0 rounded-full px-3.5 py-1.5 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring";

  // On a wallpaper, each bit of bare text sits on a small pill with the same surface/text pair the chat boxes use.
  const pill = wallpaper ? {
    color: "var(--wallpaper-text)", background: "var(--wallpaper-surface-strong)", border: "1px solid var(--wallpaper-border)",
  } : undefined;
  const cancel = () => navigate.toPluginPanel(PEEK_PANEL_PATH, { subPath: role.name, replace: true });
  const avatar = (size: number) => <AgentAvatar name={role.name} dot={{ color: "transparent", label: "New chat", tone: "idle" }} size={size} color={role.color} eyeColor={role.eyeColor} shape={role.shape} eyes={role.eyes} avatar={custom?.dataUrl ?? null} avatarStill={custom?.stillDataUrl ?? null} />;
  const title = role.isCoordinator ? "New chat" : kind === "main" ? "Main chat" : "New task";
  const heading = title === "New task" ? `New task for ${label}` : `${title} with ${label}`;

  // Decide once. A provider refresh must never unmount an open draft.
  useLayoutEffect(() => {
    if (choosing !== null || (!availability.error && (checking || status === "loading"))) return;
    const current = providers.find(item => item.id === provider && isInstalled(item));
    const initial = provider ? current : selected;
    if (initial) openDraft(initial);
    else setChoosing(true);
  }, [choosing, checking, status, selected, availability.error, providers, provider, machine]);
  if (choosing === null) return <div ref={page} data-role-chat-page="" className="h-full">
    <p className="p-5 text-sm text-muted-foreground" role="status">Opening chat…</p>
  </div>;
  if (!choosing) {
    // Like a normal chat: header on top, empty transcript in the middle, composer docked at the bottom.
    // No panel behind it, so the wallpaper (if any) shows edge to edge.
    return (
      <div ref={page} data-role-chat-page="" className="h-full overflow-hidden">
        <style>{wallpaperStyle}</style>
        {/* The wallpaper's "settings" rule gives every direct child div min-height:100% and a blur. Keep exactly one
            child, the full-height column, so the dock can't be pushed below the page; no blur on it, the pills carry their own. */}
        <div data-role-chat-column="" className="flex h-full min-h-0 flex-col" style={{ backdropFilter: "none", WebkitBackdropFilter: "none" }}>
        <header className="relative flex shrink-0 items-center justify-center px-4 py-3" data-role-chat-identity={role.name}>
          <div className="flex items-center gap-3 rounded-full py-1 pl-1 pr-4" style={pill} data-role-chat-pill="identity">
            {avatar(44)}
            <div className="flex flex-col leading-tight">
              <h1 className="text-base font-semibold" aria-label={heading}>{label}</h1>
              <span className="text-xs" style={{ opacity: 0.75 }}>{title}</span>
            </div>
          </div>
          <button type="button" className={`${button} absolute right-3 top-1/2 -translate-y-1/2 ${wallpaper ? "" : "hover:bg-accent/40"}`} style={pill} data-role-chat-pill="cancel" onClick={cancel}>
            Cancel
          </button>
        </header>
        <div className="flex min-h-0 flex-1 items-center justify-center px-4" data-role-chat-empty="">
          <p className="rounded-full px-4 py-1.5 text-sm" style={wallpaper ? pill : { opacity: 0.7 }} data-role-chat-pill="greeting">Say hi to {label}</p>
        </div>
        <div data-role-chat-dock="" className="mx-auto w-full max-w-[760px] shrink-0 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {learning.data?.enabled && <div className="mb-3">
            <LearningCard composer={composer} next={learning.data.next} daysSinceLastVisit={learning.data.daysSinceLastVisit} />
          </div>}
          {notSent && (
            <div role="alert" className="mb-3 rounded-lg border border-border bg-background/90 px-3 py-2 text-sm text-foreground" data-role-chat-not-sent="">
              <p>{notSent.message}</p>
              {notSent.existingMain && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" className={`${button} bg-foreground text-background`} onClick={() => navigate.toThread(notSent.existingMain!)}>Open main chat</button>
                  {/* Same draft key, so the unsent text moves with it and is sent only if the person sends it there. */}
                  <button type="button" className={`${button} ring-1 ring-border hover:bg-accent`} onClick={() => navigate.toPluginPanel(ROLE_CHAT_PATH, { subPath: role.name, replace: true })}>Send it as a new task instead</button>
                </div>
              )}
            </div>
          )}
          <NewThreadComposer
            draftKey={draftKey}
            layout="document"
            focusRequest={1}
            defaultProjectId={projects.find((project) => project.isPersonal)?.id}
            defaultProviderId={providerId}
            defaultModel={role.execution?.providerId === providerId ? role.execution?.model : undefined}
            defaultPermissionMode={initialMode}
            placeholder={learning.data?.enabled ? "Ask a question or try an answer…" : `Message ${label}…`}
            onSubmit={async (request) => {
              setNotSent(null);
              try {
                const { threadId } = await start.mutate({ role: role.name, request, kind });
                navigate.toThread(threadId);
              } catch (error) {
                // Rethrow so the composer keeps the text, files and mentions; say plainly that nothing was sent.
                const message = error instanceof Error ? error.message : "";
                const existingMain = message.includes("already has a main chat") ? /@thread:([A-Za-z0-9_-]+)/.exec(message)?.[1] : undefined;
                setNotSent(existingMain
                  ? { message: `${label} already has a main chat, started from another window. Your message wasn't sent and is still below.`, existingMain }
                  : { message: `Your message wasn't sent and is still below. ${message.replace(/^[a-z_]+: HTTP \d{3}: /, "")}`.trim() });
                throw error;
              }
            }}
          />
        </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={page} data-role-chat-page="" className="h-full overflow-y-auto">
      <style>{wallpaperStyle}</style>
      {/* On a wallpaper the page sits on its own surface, so text always matches what is behind it. */}
      <div className="mx-auto w-full max-w-[720px] px-4 pt-5" data-role-chat-surface={wallpaper ? "" : undefined} style={wallpaper ? {
        color: "var(--wallpaper-text)", background: "var(--wallpaper-surface-strong)", border: "1px solid var(--wallpaper-border)",
        borderRadius: 24, marginTop: 16, paddingBottom: 16, boxShadow: "var(--hotz-rim,var(--wallpaper-glass))",
        // Foreground and background flip together: buttons use them as a pair (bg-foreground text-background).
        ["--muted-foreground" as string]: "var(--wallpaper-text-muted)", ["--foreground" as string]: "var(--wallpaper-text)",
        ["--background" as string]: "var(--wallpaper-accent-text)",
      } : undefined}>
        {/* The chat has no thread until the first send, so show who it's with here. */}
        <div className="mb-4 flex flex-col items-center gap-2" data-role-chat-identity={role.name}>
          {avatar(72)}
        </div>
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-xl font-semibold">{heading}</h1>
          <button type="button" className={`${button} text-muted-foreground hover:bg-accent hover:text-foreground`} onClick={cancel}>
            Cancel
          </button>
        </div>
          <form className="mt-4" onSubmit={(event) => { event.preventDefault(); if (selected) openDraft(selected); }}>
            <fieldset>
              <legend className="mb-2 text-sm font-medium">Choose a provider</legend>
              <div data-harness-grid="" className="grid grid-cols-2 gap-3 min-[520px]:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {providers.map((provider) => {
                  const installed = isInstalled(provider);
                  const missingHere = isMissing(provider);
                  const checked = installed && provider.id === providerId;
                  const missing = `${provider.displayName} isn't installed`;
                  return (
                    <label
                      key={provider.id}
                      data-harness-tile={provider.id}
                      data-installed={installed ? "true" : "false"}
                      data-checking={checking ? "true" : undefined}
                      data-selected={checked ? "true" : "false"}
                      aria-disabled={installed ? undefined : true}
                      tabIndex={missingHere ? 0 : undefined}
                      title={missingHere ? missing : undefined}
                      onMouseEnter={() => missingHere && setHint(provider.id)}
                      onMouseLeave={() => setHint((current) => current === provider.id ? null : current)}
                      onFocus={() => missingHere && setHint(provider.id)}
                      onBlur={() => setHint((current) => current === provider.id ? null : current)}
                      onClick={() => missingHere && setHint(provider.id)}
                      className={`relative flex min-h-[120px] flex-col items-center justify-center gap-2 rounded-2xl border px-2 py-3 text-center text-sm font-medium outline-none transition focus-within:ring-2 focus-visible:ring-2 ${installed ? "cursor-pointer" : checking ? "cursor-wait" : "cursor-not-allowed"}`}
                      style={{
                        background: "rgba(255,255,255,.06)",
                        // The glass plugin blurs each tile. There is only a flat page or the already-blurred surface
                        // behind them, so it adds nothing, and a dozen live blurs can flash a seam on partial repaints.
                        backdropFilter: "none", WebkitBackdropFilter: "none",
                        borderColor: checked ? accent : "rgba(255,255,255,.12)",
                        boxShadow: checked ? `0 0 0 2px ${accent}` : undefined,
                      }}
                    >
                      <input
                        type="radio"
                        name="bot-chat-harness"
                        className="sr-only"
                        checked={checked}
                        disabled={!installed}
                        onChange={() => { if (installed) setProviderId(provider.id); }}
                      />
                      {/* Dim only the tile's contents, so the "isn't installed" note stays readable. */}
                      <span data-harness-body="" className={`flex flex-col items-center gap-2 ${missingHere ? "opacity-40 grayscale" : ""}`}>
                        <ProviderMark provider={provider} />
                        <span>{provider.displayName}</span>
                        {provider.id === role.execution?.providerId && <span className="text-xs opacity-70">Bot default</span>}
                      </span>
                      {checked && (
                        <span data-harness-check="" aria-hidden className="absolute right-2 top-2 flex size-5 items-center justify-center rounded-full text-xs text-white" style={{ background: accent }}>✓</span>
                      )}
                      {missingHere && hint === provider.id && (
                        <span role="tooltip" data-harness-tooltip="" className="pointer-events-none absolute -top-2 left-1/2 z-10 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-lg bg-black/85 px-2 py-1 text-xs font-normal text-white">{missing}</span>
                      )}
                    </label>
                  );
                })}
              </div>
              {checking && !availability.error && <p role="status" className="mt-2 text-sm text-muted-foreground">Checking which providers are installed…</p>}
              {checking && availability.error && (
                <p role="alert" className="mt-2 flex items-center gap-2 text-sm text-destructive">
                  Couldn't check which providers are installed.
                  <button type="button" className={`${button} ring-1 ring-border hover:bg-accent`} onClick={() => void availability.refetch()}>Try again</button>
                </p>
              )}
              {status === "loading" && <p className="mt-2 text-sm text-muted-foreground">Loading providers…</p>}
              {status === "error" && <p role="alert" className="mt-2 text-sm text-destructive">Couldn’t load providers.</p>}
            </fieldset>
            <button type="submit" disabled={!selected} className={`${button} mt-3 bg-foreground text-background disabled:opacity-50`}>Continue</button>
          </form>
      </div>
    </div>
  );
}
