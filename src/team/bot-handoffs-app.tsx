import {
  experimental_useRpcKeyedQuery as useRpcKeyedQuery,
  type ExperimentalMessageMetadataProps,
} from "@get-bb/plugin-sdk/app";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HelperReply } from "./helper-reply";
import { AgentAvatar, StaticAskerAvatar } from "../appearance/avatar-motion";
import { useCardEnterMotion, useMotionLevel } from "../appearance/motion";
import { useRoleAvatars } from "../bots/role-avatars-app";
import { StillAvatar } from "../interface/classic-activity";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { botHandoffsContract, type BotHandoff } from "./bot-handoffs-contract";
import { teamContract, type RoleRecord } from "./team";

function Direction() {
  const arrow = useCardEnterMotion<HTMLSpanElement>({ distancePx: 2, durationMs: 180 });
  return <span ref={arrow} aria-hidden="true" className="shrink-0 text-base leading-none">→</span>;
}

function HandoffLine({ route, message }: { route: BotHandoff; message: boolean }) {
  const roles = useSharedNullRpcQuery(teamContract, "listRoles");
  const { avatarFor } = useRoleAvatars();
  const visible = (name: string) => roles.data?.find(role => role.name === name && !(role.effectiveTitanPrivate ?? role.titanPrivate));
  const from = visible(route.from);
  const to = visible(route.to);
  if (!from || !to || roles.error) return null;

  function bot(role: RoleRecord) {
    const image = avatarFor(role.name);
    return <span className="inline-flex min-w-0 items-center gap-1 font-medium text-foreground">
      <StaticAskerAvatar name={role.name} lead={role.isCoordinator} color={role.color} eyes={role.eyes}
        eyeColor={role.eyeColor} shape={role.shape} avatar={image?.dataUrl} avatarStill={image?.stillDataUrl} size={18} />
      <bdi className="truncate">{role.displayName ?? role.name}</bdi>
    </span>;
  }

  const line = <span data-bot-handoff={route.action} dir="ltr" role="img"
    aria-label={`${route.action === "Assigned" ? "Task" : route.action === "Called" ? "Call" : route.action} from ${from.displayName ?? from.name} to ${to.displayName ?? to.name}`}
    className="my-1 flex min-w-0 max-w-full flex-wrap items-center gap-x-1.5 text-xs leading-5 text-muted-foreground">
    <span className="inline-flex min-w-0 max-w-full items-center gap-1">
      {bot(from)}
      <Direction />
      {bot(to)}
    </span>
    <span className="shrink-0">{route.action}</span>
  </span>;
  return message && (route.action === "Reply" || route.action === "Update")
    ? <HelperReply from={from} to={to} avatarFor={avatarFor} fallback={line} /> : line;
}

export function BotHandoffs({ threadId, seq }: { threadId: string; seq?: number }) {
  const simple = useSharedNullRpcQuery(teamContract, "getSimpleMode");
  const enabled = simple.data?.on === true && !simple.error;
  const lookup = `${threadId}~${seq ?? "task"}`;
  const rows = useRpcKeyedQuery({ contract: botHandoffsContract, method: "botHandoffs", keys: [lookup], enabled });
  if (!enabled || rows.error) return null;
  return rows.data?.[lookup]?.map((route, index) => <HandoffLine key={`${lookup}:${index}`} route={route} message={seq !== undefined} />);
}

export function MessageHandoffs({ message }: ExperimentalMessageMetadataProps) {
  if (message.role !== "user" || (message.initiator === "user" && message.messageSeq !== 1)) return null;
  return <>
    <BotHandoffs threadId={message.threadId} seq={message.messageSeq} />
    {message.initiator === "agent" && <SenderChip key={message.id} lookup={`${message.threadId}~${message.messageSeq}`} />}
  </>;
}

// BB renders a prompt mention inside the timeline summary. Leave the link,
// its label, and the separate MessageSquare and expand controls in BB's hands.
function SenderChip({ lookup }: { lookup: string }) {
  const marker = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<{ link: Element; id: string } | null>(null);
  useLayoutEffect(() => {
    const row = marker.current?.closest("[data-timeline-row-id]");
    if (!row) return;
    const sync = () => {
      const link = row.querySelector(':scope > div.rounded-md > [class~="group/timeline-row"] svg[data-icon="MessageSquare"] + span > a[data-prompt-mention="true"]');
      const id = link?.getAttribute("data-prompt-mention-serialized-text")?.match(/^@thread:([A-Za-z0-9_-]{1,128})$/)?.[1];
      if (!link || !id || !link.firstElementChild?.matches('svg[data-icon="UserRound"]')) setHost(null);
      else setHost(old => old?.link === link && old.id === id ? old : { link, id });
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(row, { subtree: true, childList: true, attributeFilter: ["data-prompt-mention-serialized-text", "data-icon", "data-prompt-mention"] });
    return () => observer.disconnect();
  }, []);
  return <span hidden ref={marker}>
    <style href="crystalbot-sender-face" precedence="default">{`
      a:has(> [data-sender-face]) { min-width: 0 }
      a:has(> [data-sender-face]) > svg[data-icon="UserRound"] { display: none }
    `}</style>
    {host && createPortal(<SenderFace lookup={`${lookup}~${host.id}`} />, host.link)}
  </span>;
}

function SenderFace({ lookup }: { lookup: string }) {
  const mode = useSharedNullRpcQuery(teamContract, "getSimpleMode");
  const enabled = mode.data?.on === true && !mode.error;
  const rows = useRpcKeyedQuery({ contract: botHandoffsContract, method: "botHandoffs", keys: [lookup], enabled });
  const roles = useSharedNullRpcQuery(teamContract, "listRoles");
  const { avatarFor } = useRoleAvatars();
  const motion = useMotionLevel();
  const name = rows.data?.[lookup]?.[0]?.from;
  const role = roles.data?.find(bot => bot.name === name);
  if (!enabled || rows.error || roles.error || !role || (role.effectiveTitanPrivate ?? role.titanPrivate)) return null;
  const image = avatarFor(role.name);
  const face = {
    name: role.name, lead: role.isCoordinator, color: role.color, eyes: role.eyes,
    eyeColor: role.eyeColor, shape: role.shape, size: 16,
    dot: { color: "transparent", label: "Idle", tone: "idle" as const },
  };
  return <span data-sender-face="" aria-hidden="true" style={{ order: -1, display: "inline-flex", alignSelf: "center", pointerEvents: "none" }}>
    {image && motion !== "full" && !image.stillDataUrl
      ? <StillAvatar key={image.dataUrl} src={image.dataUrl} size={face.size} fallback={<AgentAvatar {...face} motionOverride="off" />} />
      : <AgentAvatar {...face} avatar={image?.dataUrl} avatarStill={image?.stillDataUrl} />}
  </span>;
}
