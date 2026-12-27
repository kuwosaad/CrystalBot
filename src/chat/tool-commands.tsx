import { useBbNavigate, useComposer, useRpc } from "@get-bb/plugin-sdk/app";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { chatMenuContract } from "./chat-menu";
import { ROLE_CHAT_PATH } from "../bots/role-chat";

export const localCommands = [
  { key: "hide-tools", title: "Hide tool calls", description: "Keep tool activity out of the chat",
    names: ["/hide-tools", "/hide-tool-calls", "/hide tools", "/hide tool call", "/hide tool calls"] },
  { key: "show-tools", title: "Show tool calls", description: "See the steps behind each reply",
    names: ["/show-tools", "/show-tool-calls", "/show tools", "/show tool call", "/show tool calls"] },
  { key: "new", title: "New chat with this bot", description: "Start fresh with the same bot and provider", names: ["/new"] },
] as const;

export type LocalCommand = typeof localCommands[number];
export type RunCommand = (command: LocalCommand) => void;

function singleLine(text: string) {
  return /[\r\n]/.test(text) ? "" : text.trim().replace(/[ \t]+/g, " ").toLowerCase();
}

export function parseToolCommand(text: string) {
  const key = exactCommand(text)?.key;
  return key === "new" || !key ? null : key === "hide-tools";
}

function exactCommand(text: string) {
  const normalized = singleLine(text);
  return localCommands.find(item => item.names.some(name => name === normalized));
}

// BB's slash menu is provider-owned. Handle only standalone local commands,
// within the thread composer that owns this banner, before BB queues or sends.
export function ToolCommands({ onChange, children }: {
  onChange: (hidden: boolean) => void | Promise<string | void>;
  children?: (run: RunCommand) => ReactNode;
}) {
  const composer = useComposer();
  const navigate = useBbNavigate();
  const rpc = useRpc<typeof chatMenuContract>();
  const pending = useRef(false);
  const anchor = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState("");
  const { draft } = composer;
  const text = draft.text;
  const threadId = composer.scope.kind === "thread" ? composer.scope.threadId : null;

  function clearCommand() {
    let cleared = false;
    composer.replace(current => {
      if (current.text !== text || current.mentions.length || current.attachments.length) return current;
      cleared = true;
      return { text: "", mentions: [] };
    });
    return cleared && !composer.draft.text;
  }

  async function openNewChat() {
    if (!threadId || pending.current) return;
    pending.current = true;
    setNotice("");
    try {
      const placements = await rpc.call("chatPlacements", { threadIds: [threadId] });
      const placement = placements[threadId];
      if (!anchor.current || composer.draft.text !== text) return;
      if (placement?.kind !== "agent") {
        setNotice("Use /new in a bot chat.");
        return;
      }
      const provider = composer.selection?.providerId;
      const suffix = provider ? "/new/" + encodeURIComponent(provider) : "/new";
      if (clearCommand()) navigate.toPluginPanel(ROLE_CHAT_PATH, { subPath: encodeURIComponent(placement.agent) + suffix });
    } catch {
      setNotice("Couldn’t open a new chat. Try /new again.");
    } finally {
      pending.current = false;
    }
  }

  function run(command: LocalCommand) {
    if (command.key === "new") { void openNewChat(); return; }
    if (!clearCommand()) return;
    const hidden = command.key === "hide-tools";
    const done = (error?: string | void) => {
      if (!anchor.current) return;
      setNotice(error || (hidden ? "Tool calls hidden. Use /show-tools to restore them." : "Tool calls shown. Use /hide-tools to hide them."));
    };
    const result = onChange(hidden);
    if (result) void result.then(done, () => done("Couldn’t save Show steps. Try again."));
    else done();
    composer.focus();
  }

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3200);
    return () => clearTimeout(timer);
  }, [notice]);

  useLayoutEffect(() => {
    const root = anchor.current?.closest<HTMLElement>("[data-app-composer]");
    const command = exactCommand(text);
    if (!root || !command || !threadId || draft.mentions.length || draft.attachments.length) return;
    function intercept(event: Event) {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      if (event.target.closest("[data-app-composer]") !== root || event.target.closest("[data-queued-message-inline-editor]")) return;
      if (event instanceof KeyboardEvent) {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key !== "Enter" || event.shiftKey || event.altKey ||
          !event.target.closest('[data-promptbox-editor-content] [contenteditable="true"]')) return;
      } else if (event.type === "click") {
        if (!event.target.closest('button[data-promptbox-submit-action]:enabled:not([aria-label^="Stop"])')) return;
      } else if (!event.target.matches("form[data-promptbox]")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      run(command!);
    }
    for (const name of ["keydown", "click", "submit"]) root.addEventListener(name, intercept, true);
    return () => {
      for (const name of ["keydown", "click", "submit"]) root.removeEventListener(name, intercept, true);
    };
  });

  return <>
    {children?.(run)}
    <div ref={anchor} className="text-xs empty:hidden">
      {notice && <span role="status">{notice}</span>}
    </div>
  </>;
}
