import { CRYSTALBOT_SETTINGS_PATH } from "../settings/preferences";
import { createPortal } from "react-dom";
import { useBotProfiles } from "../bots/bot-profile-app";
import { useChiefLook } from "../bots/bot-look-app";
import { useChiefColor } from "../bots/role-color-app";
import { useRoleAvatars } from "../bots/role-avatars-app";
import { experimental_Icon as Icon, useBbNavigate, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { Component, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { StaticAskerAvatar } from "../appearance/avatar-motion";
import { MESSAGE_SEARCH_MIN_LENGTH, useMessageSearch } from "../chat/message-search";
import { useBotOpen } from "../bots/bot-home-app";
import { CHIEF_VIEW_PATH, useOpenChat } from "../chat/chat-view-app";
import { rememberPeekFrom } from "../bots/role-page-nav";
import { useRoles } from "./simple-mode-app";
import type { Roster } from "../team/team";
import { plainClick, useDialogModal, useSlashShortcut } from "./ui-shared";

class LoadFailure extends Error {}

/**
 * A panel downloaded on first use. Only a failed download is caught here; render errors pass through.
 * Views given the same `shared` set use one download, so a retry or a reopen of one wakes the rest.
 */
export function deferred<P extends object>(load: () => Promise<ComponentType<P>>, waiting: ReactNode, failed: (retry: () => void, props: P) => ReactNode, shared = new Set<() => void>()) {
  // React.lazy remembers a rejection, so a failure readies a fresh one for the next mount or retry.
  const create = (): ComponentType<P> => lazy(() => load().then(
    (view) => ({ default: view }),
    () => { View = create(); throw new LoadFailure(); },
  )) as unknown as ComponentType<P>;
  let View = create();
  return class Deferred extends Component<P, { View: ComponentType<P>; error: unknown }> {
    state = { View, error: null as unknown };
    static getDerivedStateFromError(error: unknown) { return { error }; }
    wake = () => { if (this.state.error instanceof LoadFailure) this.setState({ View, error: null }); };
    retry = () => shared.forEach((wake) => wake());
    componentDidMount() { this.retry(); shared.add(this.wake); }
    componentWillUnmount() { shared.delete(this.wake); }
    render() {
      const { View: Loaded, error } = this.state;
      if (error instanceof LoadFailure) return failed(this.retry, this.props);
      if (error) throw error;
      return <Suspense fallback={waiting}><Loaded {...this.props} /></Suspense>;
    }
  };
}

const note = "px-5 py-2 text-sm text-muted-foreground";
const AddBotSheet = deferred(
  async () => (await import("../bots/add-bot-app")).AddBotSheet,
  <p className={note} role="status">Opening New bot…</p>,
  (retry, { close }) => <div className={note} role="alert">
    Couldn’t open New bot.
    <button type="button" className="min-h-11 px-3 font-medium" onClick={retry}>Try again</button>
    <button type="button" className="min-h-11 px-3" onClick={close}>Cancel</button>
  </div>,
);

const row = "flex min-h-11 min-w-0 items-center gap-2 rounded-[10px] px-2 py-1.5 outline-none hover:bg-sidebar-accent/50 focus-visible:ring-2 focus-visible:ring-sidebar-ring aria-[current=page]:bg-sidebar-accent";
const circle = "flex shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring";

function SimpleSearchResults({ roster, query, activeThreadId, onNavigate }: { roster: Roster; query: string; activeThreadId: string | null; onNavigate: () => void }) {
  const navigate = useBbNavigate();
  const roles = useRoles();
  const { displayName } = useBotProfiles();
  const chiefLook = useChiefLook();
  const chiefColor = useChiefColor();
  const avatars = useRoleAvatars();
  const allThreads = [...new Map([roster.chief, ...roster.chiefThreads, ...roster.agents.flatMap((agent) => agent.threads), ...roster.otherThreads].filter((thread): thread is PluginSidebarThread => Boolean(thread)).map((thread) => [thread.id, thread])).values()];
  const botOpen = useBotOpen(allThreads);
  const openChat = useOpenChat();
  const messages = useMessageSearch(query);
  const [limit, setLimit] = useState(20);
  const normalized = query.toLocaleLowerCase();
  const matches = (text: string) => text.toLocaleLowerCase().includes(normalized);
  const chiefMatches = roster.chief && (matches("Chief") || matches(displayName("Chief")));
  const bots = roster.agents.filter((agent) => agent.name !== "Chief" && (matches(agent.name) || matches(displayName(agent.name))));
  const snippets = new Map(messages.matches.map((match) => [match.threadId, match.snippet]));
  const botThreadIds = new Set(bots.flatMap((bot) => bot.threads.map((thread) => thread.id)));
  if (chiefMatches) for (const thread of roster.agents.find((agent) => agent.name === "Chief")?.threads ?? []) botThreadIds.add(thread.id);
  const nameMatch = (thread: PluginSidebarThread) => matches(thread.displayTitle) || botThreadIds.has(thread.id);
  const results = allThreads.filter((thread) => nameMatch(thread) || snippets.has(thread.id)).sort((a, b) => Number(nameMatch(b)) - Number(nameMatch(a)) || b.updatedAt - a.updatedAt);
  const openThread = (id: string) => { rememberPeekFrom(null); openChat(id); onNavigate(); };
  const openChief = () => { rememberPeekFrom(null); navigate.toPluginPanel(CHIEF_VIEW_PATH); onNavigate(); };

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 px-3 pt-1" aria-busy={messages.status === "searching"}>
      {(chiefMatches || bots.length > 0) && (
        <ul className="m-0 list-none p-0" aria-label="Matching bots">
          {chiefMatches && roster.chief && (
            <li>
              <a className={row} href={roster.chief.href} onClick={(event) => plainClick(event, openChief)}>
                <StaticAskerAvatar name="Chief" size={24} lead {...chiefLook} color={chiefColor} avatar={avatars.avatarFor("Chief")?.dataUrl} avatarStill={avatars.avatarFor("Chief")?.stillDataUrl} />
                <span className="truncate text-sm font-medium">{displayName("Chief")}</span>
              </a>
            </li>
          )}
          {bots.map((bot) => {
            const role = roles.records.find(({ name }) => name === bot.name);
            const { target } = botOpen.shortcutFor(bot.threads);
            return (
              <li key={bot.name}>
                <a className={row} href={target?.href ?? botOpen.href(bot.name, bot.threads)} onClick={(event) => plainClick(event, () => {
                  if (target) return openThread(target.id);
                  rememberPeekFrom(null);
                  botOpen.open(bot.name, bot.threads);
                  onNavigate();
                })}>
                  <StaticAskerAvatar name={bot.name} color={role?.color} eyes={role?.eyes} shape={role?.shape} eyeColor={role?.eyeColor} avatar={avatars.avatarFor(bot.name)?.dataUrl} avatarStill={avatars.avatarFor(bot.name)?.stillDataUrl} size={24} />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{displayName(bot.name)}</span>
                    {role?.description && <span className="block truncate text-xs text-muted-foreground">{role.description}</span>}
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
      {results.length > 0 && (
        <ul className="m-0 list-none p-0" aria-label="Matching threads">
          {results.slice(0, limit).map((thread) => (
            <li key={thread.id}>
              <a className={row} href={thread.href} aria-current={activeThreadId === thread.id ? "page" : undefined} onClick={(event) => plainClick(event, () => openThread(thread.id))}>
                <Icon name="MessageSquare" className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0">
                  <span className="block text-sm font-medium" style={{ whiteSpace: "normal", overflowWrap: "anywhere", paddingBlock: 5 }}>{thread.displayTitle}</span>
                  {snippets.has(thread.id) && <span className="block truncate text-xs text-muted-foreground">{snippets.get(thread.id)}</span>}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {results.length > limit && <button type="button" className="min-h-11 rounded-lg px-2 text-xs text-muted-foreground hover:bg-sidebar-accent sm:min-h-8" onClick={() => setLimit((count) => count + 20)}>Show more threads</button>}
      {!chiefMatches && !bots.length && !results.length && <p className="px-2 py-1 text-xs text-muted-foreground" role="status">{messages.status === "searching" ? "Searching messages…" : "No matches."}</p>}
      {query.length < MESSAGE_SEARCH_MIN_LENGTH && <p className="px-2 text-xs text-muted-foreground">Type {MESSAGE_SEARCH_MIN_LENGTH} characters to search messages.</p>}
      {messages.status === "error" && <p className="px-2 text-xs text-muted-foreground" role="status">Message search is unavailable.</p>}
    </div>
  );
}

function FocusSearch({ roster, activeThreadId, close }: { roster: Roster; activeThreadId: string | null; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  useDialogModal(dialog, input, { restoreFocus: true });
  return (
    <dialog ref={dialog} aria-label="Search bots and threads" onCancel={close}
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}
      style={{ inset: "10dvh 0 auto", margin: "0 auto", width: "min(94vw, 520px)", maxWidth: "94vw", maxHeight: "75dvh", borderRadius: 20 }}
      className="fixed overflow-auto border border-border bg-background text-foreground shadow-lg backdrop:bg-black/35">
      <div className="pb-3">
        <div className="sticky top-0 flex items-center gap-2 bg-background p-3">
          <input ref={input} type="search" aria-label="Search bots and threads" placeholder="Search bots and threads"
            className="h-11 min-w-0 flex-1 rounded-full bg-accent px-4 text-base" style={{ width: 0 }} value={search} onChange={(event) => setSearch(event.target.value)} />
          <button type="button" aria-label="Close search" className={`${circle} size-11`} onClick={close}><Icon name="X" className="size-4" aria-hidden /></button>
        </div>
        {search.trim() && <SimpleSearchResults key={search.trim()} roster={roster} query={search.trim()} activeThreadId={activeThreadId} onNavigate={close} />}
      </div>
    </dialog>
  );
}

export function SimpleSidebarTools({ roster, projectId, activeThreadId, onNavigate, children }: {
  roster: Roster; projectId: string | null; activeThreadId: string | null; onNavigate: () => void; children: (heading: ReactNode) => ReactNode;
}) {
  const navigate = useBbNavigate();
  const [search, setSearch] = useState("");
  const [focusSearch, setFocusSearch] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const [header, setHeader] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const panel = anchor.current?.closest('[data-sidebar="panel"]');
    if (!panel) return;
    // BB rail navigation owns this slot and can replace it without unmounting the list.
    let current: HTMLButtonElement | undefined;
    const sync = () => {
      const next = Array.from(panel.querySelectorAll<HTMLButtonElement>("[data-sidebar-header-slot] button"))
        .find(button => button.querySelector("span")?.textContent?.trim() === "New thread" ||
          button.getAttribute("aria-label")?.startsWith("New thread ("));
      if (next === current) return;
      current?.removeAttribute("data-crystal-new-thread");
      current = next;
      current?.setAttribute("data-crystal-new-thread", "");
      setHeader(current?.parentElement ?? null);
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(panel, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      current?.removeAttribute("data-crystal-new-thread");
    };
  }, []);
  useEffect(() => {
    const tools = input.current?.closest("[data-simple-tools]");
    const open = () => setFocusSearch(true);
    const close = () => setFocusSearch(false);
    tools?.addEventListener("focus-layout:search", open);
    tools?.addEventListener("focus-layout:dismiss", close);
    return () => {
      tools?.removeEventListener("focus-layout:search", open);
      tools?.removeEventListener("focus-layout:dismiss", close);
    };
  }, [header]);
  const [adding, setAdding] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const query = search.trim();
  useSlashShortcut(input, adding, true, true);

  const heading = (
    <div data-bots-label="" className="flex items-center text-xs text-muted-foreground">
      <span className="min-w-0 flex-1">Your bots</span>
      <button ref={addButton} type="button" aria-label="New bot" aria-haspopup="dialog" className={`${circle} size-11 sm:size-[34px]`} onClick={() => setAdding(true)}><Icon name="Plus" className="size-[18px]" aria-hidden /></button>
    </div>
  );

  const field = (
    <div className={header ? "flex min-w-0 flex-1 items-center px-1" : "flex items-center px-3 pt-2 pb-1.5"} data-bb-plugin-root="" data-bb-plugin="running-threads-plus" data-simple-tools="">
      <div className="flex h-11 min-w-0 sm:h-8 flex-1 items-center gap-1.5 rounded-full bg-sidebar-accent/55 pr-1 pl-2.5 ring-1 ring-sidebar-border focus-within:ring-sidebar-ring">
        <Icon name="Search" className="size-[15px] shrink-0 text-muted-foreground" aria-hidden />
        <input ref={input} type="search" aria-label="Search bots and threads" aria-keyshortcuts="/" value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape" && search) { event.preventDefault(); event.stopPropagation(); setSearch(""); } }} placeholder="Search" autoComplete="off" className="min-w-0 flex-1 bg-transparent text-base outline-none sm:text-[13px] [&::-webkit-search-cancel-button]:hidden" />
        {search && <button type="button" aria-label="Clear search" className={`${circle} size-11 sm:size-6`} onClick={() => { setSearch(""); input.current?.focus(); }}><Icon name="X" className="size-3.5" aria-hidden /></button>}
      </div>
    </div>
  );

  return (
    <>
      <style>{`
        [data-sidebar-header-slot] button[data-crystal-new-thread] { display:none!important }
        /* Focus portals its dock to body. Keep its arrow if BB omits the toggle. */
        body:has([data-app-shell][data-fl-mode="dock"] [data-sidebar="trigger"]:not([hidden],:disabled))
          > #focus-layout > nav > button[aria-label="Expand sidebar"] { display:none!important }
        [data-app-shell]:has([data-sidebar="trigger"]:not([hidden],:disabled)) [data-sidebar="panel"]:has([data-classic-sidebar])
          [data-fl-controls]:has(> [data-focus-switch]:only-child) { display:none!important }
        [data-simple-tools] + [data-bots-label] { margin-inline:12px }
        @media (forced-colors:active) {
          [data-simple-roster] [data-trailing-dot] { border:2px solid CanvasText }
          [data-simple-tools] > div:first-child { outline:1px solid CanvasText }
          [data-simple-tools] > div:first-child:focus-within { outline:2px solid Highlight }
        }
        @media (max-width:767px), (any-pointer:coarse) {
          [data-simple-tools] > div:first-child { min-height:44px }
          [data-simple-tools] button, [data-bots-label] button[aria-label],
          [data-simple-roster] [data-agent] > div > :is([data-new-chat],[data-bot-actions],[data-thread-picker]) {
            min-width:44px; min-height:44px;
          }
        }
        @media (hover:hover) and (pointer:fine) and (not (any-pointer:coarse)) {
          @media (min-width:768px) {
            [data-simple-roster] [data-agent] > div > :is([data-new-chat],[data-bot-actions],[data-thread-picker]) {
              width:25px; height:34px;
            }
          }
          [data-simple-roster] li[data-agent]:not(:hover,:focus-within,:has([aria-expanded=true]))
            > div > :is([data-new-chat],[data-bot-actions],[data-thread-picker]) { opacity:0 }
        }
      `}</style>
      <span hidden ref={anchor} />
      {header ? createPortal(field, header) : field}
      <button type="button" data-crystalbot-settings-open=""
        className="mx-3 flex min-h-11 w-[calc(100%-24px)] items-center gap-2 rounded-full px-3 text-left text-sm font-medium text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        onClick={() => { navigate.toPluginPanel(CRYSTALBOT_SETTINGS_PATH); onNavigate(); }}>
        <Icon name="SlidersHorizontal" className="size-4 shrink-0" aria-hidden />
        CrystalBot settings
      </button>
      {query ? (
        <>
          {heading}
          <SimpleSearchResults key={query} roster={roster} query={query} activeThreadId={activeThreadId} onNavigate={onNavigate} />
        </>
      ) : children(heading)}
      {focusSearch && createPortal(<FocusSearch roster={roster} activeThreadId={activeThreadId} close={() => setFocusSearch(false)} />, document.body)}
      {adding && <AddBotSheet projectId={projectId} onNavigate={onNavigate} close={() => { setAdding(false); addButton.current?.focus(); }} />}
    </>
  );
}
