import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useState, type ReactNode } from "react";
import { BotAvatarView } from "../appearance/avatar-motion";
import { useMotionLevel } from "../appearance/motion";
import { useBotProfiles } from "../bots/bot-profile-app";
import { useRoleAvatars } from "../bots/role-avatars-app";
import { relativeTime } from "../chat/thread-groups";

export const listClass = "m-0 list-none overflow-hidden rounded-2xl border border-border/50 bg-card/80 p-0 divide-y divide-border/35";
export const rowClass = "flex min-h-11 min-w-0 items-center gap-3 px-3 py-2.5 text-left text-[13px] hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
export const quietClass = "min-h-11 rounded-full px-3 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

export type ActivityItem = {
  id: string;
  threadId: string | null;
  title: string;
  bot: string | null;
  status: string;
  updatedAt?: number;
  actions?: ReactNode;
};

type Tone = "idle" | "running" | "needsYou";

export function ActivityFace({ bot, tone = "idle" }: { bot: string | null; tone?: Tone }) {
  const { data } = useBotProfiles();
  const { avatarFor } = useRoleAvatars();
  const motion = useMotionLevel();
  if (!bot) return <span aria-hidden className="mx-2.5 size-2 shrink-0 rounded-full bg-muted-foreground/50" />;
  const role = data?.find(role => role.name === bot || role.displayName === bot || (bot === "Chief" && role.isCoordinator));
  const name = role?.name ?? bot;
  const image = avatarFor(name);
  return <BotAvatarView name={name} lead={role?.isCoordinator || bot === "Chief"} size={28}
    color={role?.color} eyes={role?.eyes} eyeColor={role?.eyeColor} shape={role?.shape}
    avatar={image?.dataUrl} avatarStill={image?.stillDataUrl} motion={motion}
    dot={{ tone, label: tone === "running" ? "Running" : tone === "needsYou" ? "Needs you" : "", color: "transparent" }} />;
}

function ActivityRow({ item, tone }: { item: ActivityItem; tone: Tone }) {
  const navigate = useBbNavigate();
  const { displayName } = useBotProfiles();
  const { threadId, bot, title, status, updatedAt } = item;
  const content = <>
    <ActivityFace bot={bot} tone={tone} />
    <span className="min-w-0 flex-1">
      <span className="block truncate font-medium" title={title}>{title}</span>
      <span className="mt-0.5 block text-xs tabular-nums leading-4 text-muted-foreground [overflow-wrap:anywhere]">
        {bot && displayName(bot) !== title && <>{displayName(bot)} · </>}{status}
      </span>
    </span>
    {tone === "needsYou" ? <span className="shrink-0 text-xs font-medium">Open</span>
      : updatedAt != null && <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{relativeTime(updatedAt, Date.now())}</span>}
  </>;
  return <li data-open-work-item={item.id}>
    {threadId ? <button className={`${rowClass} w-full`} type="button" onClick={() => navigate.toThread(threadId)}>{content}</button>
      : <div className="flex min-h-11 items-center gap-3 px-3 py-2.5 text-[13px]">{content}</div>}
    {item.actions && <div className="px-3 [overflow-wrap:anywhere] [&_button]:min-h-11 [&_button]:max-w-full [&:not(:empty)]:pb-2">{item.actions}</div>}
  </li>;
}

export function ActivityGroup({ group, title, items }: {
  group: string; title: string; items: ActivityItem[];
}) {
  const [shown, setShown] = useState(5);
  if (!items.length) return null;
  const collapsible = group !== "needsYou" && group !== "running" && items.length > 5;
  const expanded = shown >= items.length;
  const tone = group === "needsYou" || group === "running" ? group : "idle";
  return <section aria-label={title} data-open-work-group={group}>
    <h2 className="m-0 mb-2 flex items-center gap-2 px-1 text-[13px] font-medium">
      {tone === "needsYou" && <span aria-hidden className="size-2 rounded-full bg-amber-500/80" />}{title}
    </h2>
    <ul className={listClass}>
      {(collapsible && !expanded ? items.slice(0, shown) : items).map(item =>
        <ActivityRow key={item.id} item={item} tone={tone} />)}
      {collapsible && <li><button type="button" className={`${quietClass} w-full`} aria-expanded={expanded}
        onClick={() => setShown(expanded ? 5 : group === "stopped" ? items.length : shown + 5)}>{expanded ? "Show less" : group === "stopped" ? `Show all (${items.length})` : "Show more"}</button></li>}
    </ul>
  </section>;
}
