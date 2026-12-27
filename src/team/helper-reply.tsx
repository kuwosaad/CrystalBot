import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { StaticAskerAvatar } from "../appearance/avatar-motion";
import type { useRoleAvatars } from "../bots/role-avatars-app";
import type { RoleRecord } from "./team";
import { replyStyle } from "./helper-reply-style";

const outcomes = new Map([
  ["CircleCheck", "finished"], ["CircleX", "Failed"],
  ["AlertTriangle", "Needs attention"], ["AlertCircle", "Interrupted"],
]);

// Only enhance BB's known single-thread header. Never infer an outcome from
// message text, or from how many routes survived a batch's privacy checks.
function header(card: Element) {
  const control = card.querySelector(':scope > [class~="group/timeline-row"] > :is(button[aria-expanded],div)');
  const icon = control?.querySelector(":scope > span > span > svg[data-icon]");
  const status = outcomes.get(icon?.getAttribute("data-icon") ?? "");
  const link = icon?.nextElementSibling?.querySelector(":scope > a[href]");
  if (!status || !link?.textContent || card.childElementCount !== 2 || !icon?.parentElement) return null;
  return { summary: icon.parentElement, title: link.textContent, status, short: control?.tagName === "DIV" };
}

type Branch = { count: number; last: boolean };
type Member = { chief: string; update: (branch: Branch) => void };

// One observer per realized timeline. Any intervening element ends a run,
// including a spacer, another plugin's row or a newly loaded message.
function watchList(list: Element) {
  const members = new Map<Element, Member>();
  function refresh() {
    let run: Member[] = [];
    function flush() {
      run.forEach(({ update }, i) => update({ count: i ? 0 : run.length, last: i === run.length - 1 }));
      run = [];
    }
    for (const row of Array.from(list.children)) {
      const member = members.get(row);
      if (run.length && member?.chief !== run[0].chief) flush();
      if (member) run.push(member);
    }
    flush();
  }
  const observer = new MutationObserver(refresh);
  observer.observe(list, { childList: true });
  return { members, refresh, observer };
}
const lists = new WeakMap<Element, ReturnType<typeof watchList>>();

export function HelperReply({ from, to, avatarFor, fallback }: {
  from: RoleRecord; to: RoleRecord; avatarFor: ReturnType<typeof useRoleAvatars>["avatarFor"]; fallback: ReactNode;
}) {
  const marker = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<ReturnType<typeof header>>(null);
  const [branch, setBranch] = useState<Branch>({ count: 1, last: true });
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const row = marker.current?.closest("[data-timeline-row-id]");
    const card = row?.querySelector(":scope > div.rounded-md");
    if (!card) return;
    const sync = () => {
      const next = header(card);
      setHost(old => old?.summary === next?.summary && old?.title === next?.title && old?.status === next?.status
        && old?.short === next?.short ? old : next);
    };
    sync();
    // BB may replace a static heading with a toggle when the preview overflows.
    const observer = new MutationObserver(sync);
    observer.observe(card.firstElementChild ?? card, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const row = marker.current?.closest("[data-timeline-row-id]");
    const list = row?.parentElement;
    if (!host || !row || !list?.matches("[data-timeline-items]") || !to.isCoordinator) return;
    const group = lists.get(list) ?? watchList(list);
    lists.set(list, group);
    group.members.set(row, { chief: to.name, update: next => {
      setBranch(old => old.count === next.count && old.last === next.last ? old : next);
    } });
    group.refresh();
    return () => {
      group.members.delete(row);
      group.refresh();
      if (!group.members.size) {
        group.observer.disconnect();
        lists.delete(list);
      }
    };
  }, [host, to.isCoordinator, to.name]);

  function face(role: RoleRecord) {
    const image = avatarFor(role.name);
    return <StaticAskerAvatar name={role.name} lead={role.isCoordinator} color={role.color} eyes={role.eyes}
      eyeColor={role.eyeColor} shape={role.shape} avatar={image?.dataUrl} avatarStill={image?.stillDataUrl} size={20} />;
  }

  const finished = host?.status === "finished";
  const label = host && <>
    {!finished && <span data-reply-dot="" aria-hidden="true"><span>{host.status}</span></span>}
    {face(from)}
    <span data-reply-title="">{host.title}</span>
    {finished && <span data-reply-finished="">finished</span>}
  </>;
  return <>
    <span ref={marker} hidden />
    {!host ? fallback : <>
      <style href="liquid-helper-replies" precedence="default">{replyStyle}</style>
      {branch.count > 1 && <span data-reply-root="">{face(to)}{to.displayName ?? to.name}<span>{branch.count} replies</span></span>}
      {createPortal(<span data-bot-reply={host.status} data-branch={branch.count === 1 ? undefined : branch.last ? "last" : "next"}>
        {host.short ? <button type="button" aria-expanded={expanded} aria-label={`${host.title}, ${host.status}`}
          onClick={() => setExpanded(!expanded)}>{label}</button> : <span aria-hidden="true">{label}</span>}
        {!finished && <span data-reply-status="" aria-hidden="true">{host.status}</span>}
      </span>, host.summary)}
    </>}
  </>;
}
