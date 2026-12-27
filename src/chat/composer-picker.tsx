import type { ComposerDraft, ComposerMention } from "@get-bb/plugin-sdk/app";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export type Trigger = { menu: HTMLElement; floating: boolean; editor: HTMLElement; token: string; from: number };

function textAfterCaret(editor: HTMLElement) {
  const selection = editor.ownerDocument.getSelection();
  if (!selection?.isCollapsed || !selection.rangeCount || !editor.contains(selection.anchorNode)) return null;
  const tail = selection.getRangeAt(0).cloneRange();
  tail.setEnd(editor, editor.childNodes.length);
  return tail.toString();
}

// BB renders chips without their leading trigger and a Range loses line breaks.
// Count plain triggers after the marked search instead of comparing those strings.
function markedOffset(char: string, editor: HTMLElement, mark: Element | null, text: string, mentions: readonly ComposerMention[]) {
  const tail = editor.ownerDocument.createRange();
  tail.selectNodeContents(editor);
  if (mark) tail.setStartAfter(mark);
  else {
    const selection = editor.ownerDocument.getSelection();
    if (!selection?.isCollapsed || !editor.contains(selection.anchorNode)) return -1;
    tail.setStart(selection.anchorNode!, selection.anchorOffset);
  }
  const copy = tail.cloneContents();
  copy.querySelectorAll("[data-prompt-mention]").forEach(chip => { chip.textContent = ""; });
  const remaining = copy.textContent?.match(new RegExp(char, "g"))?.length ?? 0;
  const offsets = Array.from(text.matchAll(new RegExp(char, "g")), match => match.index)
    .filter(pos => !mentions.some(m => m.from <= pos && m.to > pos));
  return offsets.at(-1 - remaining) ?? -1;
}

// BB 0.52 opens the menu on @, but only queries plugins after a non-empty search.
// Keep BB's placement and dismissal, and yield to its search for other resources.
function activeTrigger(char: "@" | "/", root: Element, text: string, mentions: readonly ComposerMention[]): Trigger | null {
  const native = root.querySelector<HTMLElement>("[data-promptbox-typeahead-menu]");
  const editor = root.querySelector<HTMLElement>('[data-promptbox-editor-content] [contenteditable="true"]');
  if (!editor || editor.closest("[data-queued-message-inline-editor]")) return null;
  const mark = editor.querySelector(".suggestion");
  const marked = mark?.textContent;
  if (marked && !marked.startsWith(char)) return null;
  // BB's slash query can be plain text, even between two pills. Use only
  // the token up to the caret and verify it against the SDK draft below.
  const selection = editor.ownerDocument.getSelection();
  const caret = selection?.anchorNode;
  const inline = char === "/" && !marked && selection?.isCollapsed && caret?.nodeType === Node.TEXT_NODE && editor.contains(caret)
    ? caret.textContent?.slice(0, selection.anchorOffset).match(/\/[^/@\n\r]{0,80}$/u)?.[0] : undefined;
  // BB may mark only the first word after a slash. Extend to the caret
  // when the rest of the draft is part of the same plain-text search.
  const phrase = char === "/" && marked && textAfterCaret(editor) === ""
    ? text.match(/(?:^|\s)(\/[^/@\n\r]{0,80})$/u)?.[1] : undefined;
  const token = (marked && phrase?.startsWith(marked) ? phrase : marked) || inline || (char === "@" ? text.match(/(?:^|\s)(@[^@\n\r]{0,40})$/u)?.[1]
    : text.match(/(?:^|\s)(\/[^/@\n\r]{0,80})$/u)?.[1]);
  if (!token || /^[@/]\s/.test(token)) return null;
  // BB removes empty results and closes at word boundaries. Keep matching
  // slash typos and multiword bot names while focus stays in this editor.
  const menu = native ?? ((char === "@" && /\s/.test(token) || char === "/" && token.length > 1) && editor === editor.ownerDocument.activeElement
    ? editor.closest<HTMLElement>("[data-promptbox-layout]") : null);
  if (!menu) return null;
  const last = text.lastIndexOf(token);
  const from = (mark || inline) && text.indexOf(token) !== last
    ? markedOffset(char, editor, mark, text, mentions) : last;
  if (from < 0 || (from > 0 && !/\s/.test(text[from - 1]) && !mentions.some(m => m.to === from))) return null;
  if (!text.startsWith(token, from) || (!marked && !inline && textAfterCaret(editor) !== "")) return null;
  return { menu, floating: !native, editor, from, token };
}

export function usePickerTrigger(draft: ComposerDraft, char: "@" | "/") {
  const anchor = useRef<HTMLSpanElement>(null);
  const [trigger, setTrigger] = useState<Trigger | null>(null);
  const [nativeFrom, setNativeFrom] = useState<number | null>(null);

  useLayoutEffect(() => {
    const root = anchor.current?.closest("[data-app-composer]");
    if (!root || !Array.from(draft.text.matchAll(new RegExp(char, "g"))).some(({ index }) =>
      !draft.mentions.some(m => m.from <= index && index < m.to))) {
      setTrigger(null);
      setNativeFrom(null);
      return;
    }
    function sync() {
      const next = activeTrigger(char, root!, draft.text, draft.mentions);
      setTrigger(prev => prev?.menu === next?.menu && prev?.editor === next?.editor &&
        prev?.token === next?.token && prev?.from === next?.from ? prev : next);
      // BB remounts its menu as the search changes. Keep "All mentions" for the whole token.
      setNativeFrom(from => from !== null && draft.text[from] === char && (!next || next.from === from) ? from : null);
    }
    sync();
    const observer = new MutationObserver(records => {
      if (records.some(({ target }) => !(target instanceof Element && target.closest("[data-bot-picker]")))) sync();
    });
    observer.observe(root, { childList: true, subtree: true });
    root.ownerDocument.addEventListener("selectionchange", sync);
    return () => {
      observer.disconnect();
      root.ownerDocument.removeEventListener("selectionchange", sync);
    };
  }, [char, draft.text, draft.mentions]);

  useLayoutEffect(() => {
    if (!trigger || nativeFrom === trigger.from) return;
    const { editor, from, menu } = trigger;
    const dismiss = () => setNativeFrom(from);
    const outside = (event: PointerEvent) => {
      if (!menu.querySelector("[data-bot-picker]")?.contains(event.target as Node)) dismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      if (trigger?.floating) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      dismiss();
    };
    editor.ownerDocument.addEventListener("pointerdown", outside, true);
    editor.addEventListener("keydown", escape, true);
    return () => {
      editor.ownerDocument.removeEventListener("pointerdown", outside, true);
      editor.removeEventListener("keydown", escape, true);
    };
  }, [trigger, nativeFrom]);

  return { anchor, trigger, nativeFrom, setNativeFrom };
}

type Action = { title: string; run(): void };
export function ComposerPicker<T extends { key: string }>({ trigger, title, options, choose, render, actions, back, skills, loading, initialIndex = 0 }: {
  trigger: Trigger; title: string; options: T[]; choose(option: T): void; render(option: T): ReactNode;
  actions: Action[]; back?: () => void; skills?: boolean; loading?: boolean; initialIndex?: number;
}) {
  const [highlight, setHighlight] = useState(initialIndex);
  const count = options.length + (trigger.floating && !skills ? 0 : actions.length);
  const index = Math.min(highlight, count - 1);
  const box = useRef<HTMLElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const { editor } = trigger;
    // Capture slash navigation before the composer's direct Enter fallback
    // and BB's editor handlers, only for the editor displaying this picker.
    const root = skills ? editor.ownerDocument : editor.closest("[data-app-composer]");
    if (!root) return;
    function navigate(event: Event) {
      if (!(event instanceof KeyboardEvent) || !editor.contains(event.target as Node) || event.defaultPrevented ||
          event.isComposing || event.keyCode === 229 || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (event.key === "Escape" && back) {
        event.preventDefault();
        event.stopImmediatePropagation();
        back();
        return;
      }
      if (!count || !["ArrowDown", "ArrowUp", "Enter", "Tab"].includes(event.key)) return;
      if (index < 0 && (event.key === "Enter" || event.key === "Tab")) return;
      if (trigger.floating && !skills && textAfterCaret(editor) !== "") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Enter" || event.key === "Tab") {
        if (index >= options.length) actions[index - options.length].run();
        else choose(options[index]);
        return;
      }
      setHighlight((index + (event.key === "ArrowDown" ? 1 : -1) + count) % count);
    }
    root.addEventListener("keydown", navigate, true);
    return () => root.removeEventListener("keydown", navigate, true);
  }, [trigger, options, index, count, choose, actions, back, skills]);

  const page = skills && trigger.floating ? trigger.menu.closest("[data-role-chat-page]") : null;
  useLayoutEffect(() => {
    const picker = box.current;
    if (!page || !picker) return;
    const layout = trigger.menu;
    const fit = () => {
      const top = Math.max(0, page.getBoundingClientRect().top);
      // Leave 8px between the menu and prompt, and 8px at the page edge.
      picker.style.setProperty("--skill-room", Math.max(0, layout.getBoundingClientRect().top - top - 16) + "px");
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(page);
    observer.observe(layout);
    return () => observer.disconnect();
  }, [page, trigger.menu]);

  useLayoutEffect(() => {
    const row = box.current?.querySelector('[data-highlighted=true], [aria-selected=true]');
    row?.scrollIntoView?.({ block: "nearest" });
    const prev = trigger.editor.getAttribute("aria-activedescendant");
    if (row) trigger.editor.setAttribute("aria-activedescendant", row.id);
    return () => {
      if (trigger.editor.getAttribute("aria-activedescendant") !== row?.id) return;
      if (prev) trigger.editor.setAttribute("aria-activedescendant", prev);
      else trigger.editor.removeAttribute("aria-activedescendant");
    };
  }, [index, trigger.editor]);

  const below = !page && trigger.floating && skills && trigger.editor.getBoundingClientRect().top < window.innerHeight / 2;
  return <section ref={box} data-below={below || undefined} data-bot-picker="" data-skill-picker={skills || undefined}
    data-floating={trigger.floating} onMouseDown={e => e.preventDefault()}>
    <style>{PICKER_STYLE}</style>
    <header>
      {title && <strong>{title}</strong>}
      {actions.map(({ title, run }, i) => <button key={title} type="button" id={id + "-action-" + i}
        data-highlighted={index === options.length + i} onClick={run}>{title}</button>)}
    </header>
    {loading && <span role="status" style={{ padding: "8px 11px" }}>Loading skills…</span>}
    <div role="listbox" aria-label={title || "Skills"} id={id}>
      {options.map((option, i) => (
        <button type="button" key={option.key} id={id + "-" + i} role="option" aria-selected={index === i}
          onPointerMove={e => { if (e.pointerType === "mouse") setHighlight(i); }} onClick={() => choose(option)}>
          {render(option)}
        </button>
      ))}
    </div>
  </section>;
}

const PICKER_STYLE = `
[data-promptbox-typeahead-menu]:has(> [data-bot-picker]) > :not([data-bot-picker]) { display:none }
/* BB removes the collapsed attribute before its height transition finishes. */
form[data-promptbox]:has([data-bot-picker]),
[data-promptbox-main]:has([data-bot-picker]) { overflow:visible !important }
[data-bot-picker][data-floating=true] { position:absolute; inset-inline:0; bottom:calc(100% + 8px); z-index:20 }
[data-bot-picker] [data-team-avatars] { display:grid; flex:none; width:32px; height:32px }
[data-bot-picker] [data-team-avatars] > * { grid-area:1/1 }
[data-bot-picker] [data-team-avatars] > :last-child { place-self:end }
[data-bot-picker] {
  display:flex; flex-direction:column; overflow:hidden; border:1px solid var(--border); border-radius:18px;
  max-height:min(38dvh, 336px, var(--promptbox-typeahead-max-height, 336px)); padding:0 5px 5px;
  background:var(--popover); color:var(--popover-foreground); box-shadow:0 6px 20px color-mix(in srgb,var(--foreground) 8%,transparent);
  font-size:14px; line-height:1.3;
}
[data-bot-picker] header { display:flex; align-items:center; justify-content:space-between; padding-left:11px; font-size:13px }
[data-bot-picker] header button { min-height:38px; padding:0 11px; border-radius:10px; font-size:12px; color:var(--muted-foreground) }
[data-bot-picker] header button:hover { color:var(--foreground) }
[data-bot-picker] [role=listbox] { overflow-y:auto; overscroll-behavior:contain; min-height:0 }
[data-bot-picker] [role=option] {
  display:flex; align-items:center; width:100%; min-height:50px; gap:11px; padding:6px 10px;
  border-radius:12px; text-align:left; cursor:pointer;
}
[data-bot-picker] [aria-selected=true], [data-bot-picker] header button[data-highlighted=true] {
  background:var(--accent); color:var(--accent-foreground)
}
[data-bot-picker] [data-bot-copy] { display:grid; min-width:0; gap:2px }
[data-bot-picker] [data-bot-copy] > * { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
[data-bot-picker] strong { font-weight:550 }
[data-bot-picker] [data-bot-copy] > span { color:var(--muted-foreground); font-size:12px }
[data-skill-picker][data-below] { bottom:auto; top:calc(100% + 8px) }
[data-skill-picker] { max-height:min(55dvh, var(--skill-room, 384px), 384px, var(--promptbox-typeahead-max-height, 384px)); padding-top:5px }
[data-skill-picker] header:not(:empty) { min-height:44px; color:var(--muted-foreground) }
[data-skill-picker] header button { min-height:44px; min-width:44px; font-size:13px }
[data-skill-picker] header button:first-child { margin-left:-11px }
[data-skill-picker] [data-bot-copy] { flex:1 }
[data-skill-picker] [role=listbox]:has([data-bb-menu]) [role=option]:not(:last-child) { scroll-margin-bottom:54px }
[data-skill-picker] [role=option]:has([data-bb-menu]) { position:sticky; bottom:0 }
[data-skill-picker] [aria-selected=false]:has([data-bb-menu]) { background:var(--popover) }
[data-skill-picker] small { font-size:12px; margin-left:8px; font-weight:400; color:var(--muted-foreground) }
[data-skill-picker] svg { flex:none; width:19px; height:19px; fill:none; stroke:currentColor; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; color:var(--muted-foreground) }
@media (pointer:coarse), (max-width:640px) {
  body:has([data-bot-picker]) [data-running-widget-root][data-running-widget-state=closed] { visibility:hidden }
  [data-bot-picker] header button { min-height:44px }
  [data-bot-picker] [role=option] { min-height:54px }
}
`;
