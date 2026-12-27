import { useComposer, useRpc } from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { localCommands, type LocalCommand, type RunCommand } from "../tool-commands";
import { ComposerPicker, usePickerTrigger, type Trigger } from "../composer-picker";
import type { catalogContract } from "./catalog";
import { goals, type Goal } from "./labels";
import { available, insertSkill, picks, search, type Skill } from "./skills";

type View = "picks" | "all" | "az" | Goal;
type Row = LocalCommand | { key: string; skill: Skill; showName?: boolean }
  | { key: View | "native"; title: string; description?: string };

// Always leave provider actions to BB, even when absent from its catalog.
const reserved = ["handoff", "plan", "goal", "model", "compact"];

export function SkillPicker({ run }: { run?: RunCommand }) {
  const { draft, selection, scope, key } = useComposer();
  const { anchor, trigger, nativeFrom, setNativeFrom } = usePickerTrigger(draft, "/");
  const provider = selection?.providerId;
  const projectId = scope.projectId;
  const env = selection?.environment;
  const threadId = scope.kind === "thread" ? scope.threadId : undefined;
  const environmentId = scope.kind === "thread" ? scope.environmentId ?? undefined
    : env?.type === "reuse" ? env.environmentId : undefined;
  const hostId = env?.type === "host" ? env.hostId
    : env?.type === "provider" && env.machine?.type === "existing" ? env.machine.hostId : undefined;
  const rpc = useRpc<typeof catalogContract>();
  const route = JSON.stringify([key, threadId, provider, projectId, environmentId, hostId]);
  // Only this mounted composer owns the entry. Route changes discard even
  // in-flight results, and idle composers never start a refresh timer.
  const catalog = useMemo(() => {
    if (!projectId || !provider) return;
    const input = { projectId, provider, ...(threadId && { threadId }),
      ...(environmentId ? { environmentId } : hostId ? { hostId } : {}) };
    const read = async () => {
      const { commands, counts } = await rpc.call("slashCatalog", input);
      const names = reserved.concat(commands.filter(c => c.source === "command" || c.submitOnSelect)
        .map(c => c.name.toLowerCase()));
      return { skills: available(commands, counts), names };
    };
    let pending: Promise<Catalog | null> | undefined;
    let value: Catalog | undefined;
    let expires = 0;
    const current = () => Date.now() < expires ? value : undefined;
    function load() {
      const cached = current();
      if (cached) return Promise.resolve(cached);
      return pending ??= read().then(result => {
        if (result.skills.length) {
          value = result;
          expires = Date.now() + 30_000;
        }
        return result;
      }).catch(() => null).finally(() => { pending = undefined; });
    }
    return { current, load };
  }, [route]);

  useEffect(() => {
    const root = anchor.current?.closest("[data-app-composer]");
    if (!root || !catalog) return;
    function warm() {
      const active = root?.ownerDocument.activeElement;
      if (active?.matches('[data-promptbox-editor-content] [contenteditable="true"]') &&
          root?.contains(active) && !active.closest("[data-queued-message-inline-editor]")) {
        void catalog?.load();
      }
    }
    warm();
    root.addEventListener("focusin", warm);
    return () => root.removeEventListener("focusin", warm);
  }, [catalog, anchor]);

  return <>
    <span hidden ref={anchor} />
    {trigger && trigger.from !== nativeFrom &&
      !draft.mentions.some(m => m.from <= trigger.from && m.to > trigger.from) &&
      <SkillMenu key={route + ":" + trigger.from} trigger={trigger} source={catalog} run={run}
        native={() => { setNativeFrom(trigger.from); trigger.editor.focus({ preventScroll: true }); }} />}
  </>;
}

type Catalog = { skills: Skill[]; names: string[] };
type Source = { current(): Catalog | undefined; load(): Promise<Catalog | null> };

function SkillMenu({ trigger, source, native, run }: {
  trigger: Trigger; source?: Source; native(): void; run?: RunCommand;
}) {
  const composer = useComposer();
  const { draft } = composer;
  const { from, token } = trigger;
  const [catalog, setCatalog] = useState<Catalog | null | undefined>(source?.current);
  const [view, setView] = useState<View>("picks");

  useEffect(() => {
    let active = true;
    source?.load().then(result => { if (active) setCatalog(result); });
    return () => { active = false; };
  }, [source]);

  const query = token.slice(1).trim().toLowerCase();
  useEffect(() => { setView("picks"); }, [query]);
  const standalone = run && !draft.mentions.length && !draft.attachments.length &&
    !/[\r\n]/.test(draft.text) && draft.text.trim() === token.trim();
  const prefix = "/" + query.replace(/[ \t]+/g, " ");
  const matching = query.length === 1 ? [] : localCommands.filter(c => c.names.some(name => name.startsWith(prefix)));
  const locals = standalone ? matching : [];
  if (source && catalog === undefined && !query && !trigger.floating) {
    return createPortal(<ComposerPicker<Row> skills loading trigger={trigger} title="Your picks"
      actions={[{ title: "BB menu", run: native }]} options={[]} choose={() => {}} render={renderRow} />, trigger.menu);
  }
  if (!catalog?.skills.length && (!query || !locals.length)) return null;
  const { skills, names } = catalog ?? { skills: [], names: reserved };
  const back = () => setView(view === "all" ? "picks" : "all");
  const actions = [];
  let title = "";
  let initialIndex = 0;
  let options: Row[];
  if (query) {
    const first = query.split(/\s/)[0];
    const localExact = localCommands.some(c => c.names.some(name => name === prefix || name === "/" + first));
    if (!locals.length && (names.includes(first) || localExact)) return null;
    const hits = search(skills, query);
    const preferBB = !locals.length && hits[0]?.skill.name.toLowerCase() !== query &&
      (names.some(name => name.startsWith(query)) || matching.length > 0);
    if (preferBB && trigger.floating) return null;
    options = [...locals, ...hits.slice(0, 8 - locals.length).map(({ skill, showName }) => ({ key: skill.key, skill, showName }))];
    if (!options.length) {
      if (query.includes(" ") || names.some(name => name.includes(query))) return null;
      title = "No skill for that. Just send it as a message.";
      initialIndex = -1; // Enter still sends plain text unless a row is selected.
    }
    // Only BB can run its local, plugin and instant-submit actions. Hand
    // over the unchanged query instead of simulating a command selection.
    if (preferBB) initialIndex = options.length;
    if (!trigger.floating) options.push({ key: "native", title: "BB menu" });
  } else if (view === "picks") {
    title = "Your picks";
    options = picks(skills).map(skill => ({ key: skill.key, skill }));
    options.push({ key: "all", title: "All skills" }, ...locals);
    if (!trigger.floating) actions.push({ title: "BB menu", run: native });
  } else {
    const heading = view === "all" ? "All skills" : view === "az" ? "A to Z" : goals.find(g => g[0] === view)?.[1];
    actions.push({ title: "‹  " + heading, run: back });
    if (view === "all") {
      actions.push({ title: "A to Z", run: () => setView("az") });
      options = goals.map(([key, title, description]) => ({ key, title, description }));
    } else {
      options = skills.filter(s => view === "az" || s.goal === view)
        .map(skill => ({ key: skill.key, skill, showName: view === "az" }));
    }
  }
  function choose(row: Row) {
    if ("names" in row) { run?.(row); return; }
    if (row.key === "native") { native(); return; }
    if (!("skill" in row)) { setView(row.key); return; }
    composer.replace(current => current.text === draft.text
      ? insertSkill(current, from, token, row.skill.command) : current);
    composer.focus();
  }

  return createPortal(<ComposerPicker skills key={view + ":" + token} trigger={trigger} title={title}
    actions={actions} options={options} initialIndex={initialIndex} choose={choose} back={view === "picks" ? undefined : back}
    render={renderRow} />, trigger.menu);
}

function renderRow(row: Row) {
  const item = "skill" in row ? row.skill : row;
  const icon = "skill" in row ? row.skill.icon : row.key;
  return <>
    {icon !== "all" && icon !== "native" && <svg aria-hidden="true" viewBox="0 0 24 24">{icons[icon]}</svg>}
    <span data-bot-copy="" data-bb-menu={row.key === "native" || undefined}>
      <strong>{item.title}
        {"names" in row && <small>{row.names[0]}</small>}
        {"skill" in row && row.showName && row.skill.title !== row.skill.name && <small>{row.skill.name}</small>}
        {"skill" in row && row.skill.source && <small>{row.skill.source}</small>}
      </strong>
      {item.description && <span>{item.description}</span>}
    </span>
    {!("skill" in row) && !("names" in row) && <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6" /></svg>}
  </>;
}

const icons: Record<string, React.ReactNode> = {
  new: <path d="M4 4h16v13H9l-5 4zM9 10h6m-3-3v6"/>,
  "show-tools": <><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/></>,
  "hide-tools": <path d="M3 3l18 18M9 5q7-2 13 7l-3 4M5 8l-3 4q6 9 14 7"/>,
  name: <path d="M15 4L9 20"/>,
  think: <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.200 1 2h5.200c0-.8.4-1.500 1-2A6 6 0 0 0 12 3z"/>,
  explain: <path d="M20 12a7.500 7.500 0 0 1-11 6.600L4 20l1.400-4.600A7.500 7.500 0 1 1 20 12z"/>,
  design: <path d="M4 20l1-4L16 5l3 3L8 19zM14 7l3 3"/>,
  build: <path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/>,
  write: <path d="M6 3h8l4 4v14H6zM9 12h6M9 16h6"/>,
  find: <><circle cx="11" cy="11" r="6"/><path d="M20 20l-4.500-4.500"/></>,
  team: <><circle cx="8" cy="9" r="3"/><circle cx="17" cy="10" r="2.300"/><path d="M3 19c.5-3 2.500-4.500 5-4.500s4.500 1.500 5 4.500M15.500 15c2.500-.3 4.500 1 5 3.500"/></>,
  big: <path d="M12 3l2.200 6.200L21 11l-6.800 1.800L12 19l-2.200-6.200L3 11l6.800-1.800z"/>,
  check: <path d="M5 12.500l4.500 4.500L19 7.500"/>,
};
