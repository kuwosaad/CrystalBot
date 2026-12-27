import { BotHandoffs } from "../team/bot-handoffs-app";
import { useBotProfiles } from "../bots/bot-profile-app";
import { useRoleAvatars } from "../bots/role-avatars-app";
import { reviewDisplay } from "../workflows/review-contract";
import {
  experimental_usePluginId as usePluginId,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useSdk,
  type PluginMessageDirectiveProps,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AgentAvatar, paletteForAgent } from "../appearance/avatar-motion";
import { AgentProgressBar } from "./progress-bar";
import { useRunningProgressMap } from "./running-agents-widget";
import { ResultLinks } from "./result-panel-app";
import { resultArtifacts } from "./result-artifacts";
import type { ChildDetails } from "../team/parent-board";
import { InboxEntry, lineFor, PrivacyUnavailable, useVerifiedDetails } from "../team/parent-board-app";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { dotFor, useRoles } from "../interface/simple-mode-app";
import { RESULT_CARD_DIRECTIVE_NAME, agentNameFor, teamContract } from "../team/team";
import { helperNeedsYou, isFailed, isRunning, relativeTime } from "../chat/thread-groups";

export const RESULT_CARD_DIRECTIVE = RESULT_CARD_DIRECTIVE_NAME;
const THREAD_ID = /^thr_[A-Za-z0-9_-]{1,120}$/;

export type CardTone = "done" | "review" | "reviewChanges" | "reviewBlocked" | "unverified" | "local" | "live" | "needsYou" | "stuck" | "working";

export function toneFor(thread: PluginSidebarThread, details: ChildDetails | undefined, knownCode = false): CardTone {
  if (helperNeedsYou(thread) || (details?.inbox.length ?? 0) > 0) return "needsYou";
  if (isFailed(thread) || thread.runtimeStatus === "waiting-for-host" || details?.retry?.kind === "decline") return "stuck";
  if (isRunning(thread)) return "working";
  const review = reviewDisplay(details?.reviewStage);
  if (review) return review.tone;
  if (details?.verification === "unverified" || (knownCode && (!details?.verification || details.verification === "plain"))) return "unverified";
  if (details?.verification === "local") return "local";
  if (details?.verification === "live") return "live";
  return "done";
}

const toneLabel: Record<CardTone, string> = {
  done: "finished",
  review: "is awaiting review",
  reviewChanges: "needs review fixes",
  reviewBlocked: "has a blocked review",
  unverified: "is unverified",
  local: "was built locally",
  live: "was verified live",
  needsYou: "needs you",
  stuck: "is stuck",
  working: "is working",
};

const cardClass = "my-2 w-full max-w-[560px] rounded-[20px] px-4 pt-3 pb-3.5 ring-[0.5px] ring-foreground/10";
const subtleBtn = "min-h-11 sm:min-h-7 rounded-full px-3 text-[13px] text-muted-foreground ring-1 ring-border outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";

export function usePeekHref() {
  const pluginId = usePluginId();
  return (agent: string) => `/plugins/${pluginId}/agent/${encodeURIComponent(agent)}`;
}

export function AgentResultCard({ attributes }: Pick<PluginMessageDirectiveProps, "attributes">) {
  const threadId = attributes.thread?.trim() ?? "";
  if (!THREAD_ID.test(threadId)) {
    return <span className="text-xs text-muted-foreground">(An agent card couldn’t be shown: missing thread.)</span>;
  }
  return <ResultCard threadId={threadId} attributes={attributes} />;
}

export function resultSnippet(output: string) {
  return output.replace(/```[\s\S]*?```/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#*`>]/g, "").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim().slice(0, 240);
}

function useResultOutput(threadId: string, updatedAt: number, enabled = true) {
  const sdk = useSdk();
  const [loaded, setLoaded] = useState<{ threadId: string; updatedAt: number; output: string } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void Promise.resolve().then(() => sdk.threads.output({ threadId, signal: controller.signal })).then(result => {
      if (!controller.signal.aborted) setLoaded({ threadId, updatedAt, output: result.output ?? "" });
    }).catch(() => {});
    return () => controller.abort();
  }, [sdk, threadId, updatedAt, enabled]);
  return enabled && loaded?.threadId === threadId && loaded.updatedAt === updatedAt ? loaded.output : "";
}

export function InlineResult({ links = false, threadId, updatedAt, workspace, environmentId, attributes }: { links?: boolean; threadId: string; updatedAt: number; workspace: string | null; environmentId: string | null; attributes: Readonly<Record<string, string>> }) {
  const sdk = useSdk();
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageError, setImageError] = useState(false);
  const output = useResultOutput(threadId, updatedAt);
  const snippet = resultSnippet(output);
  const image = resultArtifacts({ attributes, output, threadId, workspace }).find(item => item.kind === "image");
  async function loadImage() {
    if (!image) return;
    setImageError(false);
    if (image.source === "web") { setImageUrl(image.url); return; }
    try {
      const location = image.source === "storage"
        ? await sdk.threads.storageLocation({ threadId })
        : environmentId && workspace ? { hostId: (await sdk.environments.get({ environmentId })).hostId, storageRootPath: workspace } : null;
      if (!location?.hostId || !location.storageRootPath) throw new Error("Missing location");
      const rootPath = location.storageRootPath.replace(/\/$/, "");
      const result = await sdk.files.read({ hostId: location.hostId, rootPath, path: `${rootPath}/${image.path}` });
      const types: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
      const mime = types[image.path.split(".").at(-1)?.toLowerCase() ?? ""];
      if (!mime || result.contentEncoding !== "base64" || result.sizeBytes > 5_000_000) throw new Error("Unsupported image");
      setImageUrl(`data:${mime};base64,${result.content}`);
    } catch { setImageError(true); }
  }
  return <>
    {(snippet || image) && <div data-inline-result="" className="mt-2 grid gap-2 text-sm text-muted-foreground">
      {snippet && <p className="m-0 line-clamp-3 break-words">{snippet}</p>}
      {image && !imageUrl && <button type="button" className="min-h-11 justify-self-start rounded-lg px-3 ring-1 ring-border" onClick={() => void loadImage()}>Load image preview</button>}
      {image && imageUrl && <img src={imageUrl} alt={image.label} referrerPolicy="no-referrer" className="max-h-32 max-w-full rounded-lg object-contain" onError={() => { setImageUrl(null); setImageError(true); }} />}
      {imageError && <p role="alert">Couldn’t load the image. Open the result to see it.</p>}
    </div>}
    {links && <ResultLinks {...{threadId, workspace, environmentId, attributes, output}} />}
  </>;
}

function ResultCard({ threadId, attributes }: { threadId: string; attributes: PluginMessageDirectiveProps["attributes"] }) {
  const navigate = useBbNavigate();
  const { threads } = useSidebarThreads();
  const names = useSharedNullRpcQuery(teamContract, "listTeamNames");
  const roles = useRoles();
  const { displayName } = useBotProfiles();
  const simple = useSharedNullRpcQuery(teamContract, "getSimpleMode").data?.on === true;
  const thread = threads.find((candidate) => candidate.id === threadId);
  const activeCard = Boolean(thread && !thread.isArchived);
  const items = useMemo(() => [thread ?? threadId], [thread, threadId]);
  const liveFilter = useCallback(() => activeCard, [activeCard]);
  const { byId, knownJobs, isLoading, error: detailsError, refetch, canPreview, checking } = useVerifiedDetails(items, { liveFilter });
  const entry = byId.get(threadId);
  const knownCode = knownJobs.has(threadId);
  const avatars = useRoleAvatars();
  const runningProgress = useRunningProgressMap(thread?.projectId ?? null);

  if (detailsError || entry?.privacyUnavailable) {
    const recovery = <PrivacyUnavailable threadId={threadId} retry={refetch} />;
    if (!knownCode) return recovery;
    return <div className={cardClass} data-result-card="unverified">
      <p className="text-sm font-medium">This work is unverified.</p>
      {recovery}
    </div>;
  }
  if (checking(threadId)) return <p className="px-3 py-2 text-sm text-muted-foreground">Checking helper…</p>;
  const preview = canPreview(threadId);
  if (entry?.privateHandoff || entry?.unknownRole || (!thread && !preview)) {
    return <button type="button" className="min-h-11 px-3 text-sm hover:underline" onClick={() => navigate.toThread(threadId)}>
      {entry?.privateHandoff ? "Open private chat" : "Open chat"}
    </button>;
  }
  if (!thread) return <ArchivedCard key={threadId} threadId={threadId} attributes={attributes} simple={simple} details={entry} knownCode={knownCode} />;
  const tone = toneFor(thread, entry, knownCode);
  const agent = agentNameFor(names.data?.[threadId], roles.names);
  const title = preview ? thread.displayTitle : "Helper";
  const who = agent ?? title;
  const label = agent ? displayName(agent) : title;
  const look = agent ? roles.records.find((role) => role.name === agent) : undefined;
  const line = lineFor(thread, entry, knownCode, isLoading);
  return (
    <div className={`${cardClass} bg-background`} data-result-card={tone} role="group" aria-label={`${label} ${toneLabel[tone]}`}>
      <div className="flex items-center gap-1.5">
        <AgentAvatar
          name={who}
          dot={dotFor(thread, entry, isLoading)}
          size={24}
          eyeColor={look?.eyeColor}
          shape={look?.shape ?? null}
          avatar={avatars.avatarFor(who)?.dataUrl}
          avatarStill={avatars.avatarFor(who)?.stillDataUrl}
          eyes={look?.eyes ?? null}
          color={look?.color ?? null}
        />
        <span className={`min-w-0 truncate text-[13px] leading-[18px] ${tone === "live" ? "text-green-700 dark:text-green-400" : "text-muted-foreground"}`}>
          <span className="font-medium text-foreground">{label}</span> {toneLabel[tone]}
        </span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">{relativeTime(thread.updatedAt, Date.now())}</span>
      </div>
      {simple && preview && <BotHandoffs threadId={threadId} />}
      <p className="mt-1.5 text-[15px] leading-[22px] font-medium">{agent ? title : line}</p>
      {/* Without a bot the line is the title, so only mark it when it is a separate line quiet mode may hide. */}
      {agent && <p className="text-sm leading-5 text-muted-foreground" data-card-line="">{line}</p>}
      {tone === "working" && (
        <div className="mt-2.5" data-card-extra="">
          <AgentProgressBar
            progress={runningProgress.byId.get(threadId)?.progress ?? { kind: "indeterminate" }}
            accentColor={paletteForAgent(who, false, look?.color ?? null).mid}
            ariaLabel={`${label} progress`}
            showCount
          />
        </div>
      )}
      {preview && tone !== "working" && tone !== "needsYou" && <InlineResult links={simple} key={threadId + ":" + thread.updatedAt} threadId={threadId} updatedAt={thread.updatedAt} workspace={thread.environment?.path ?? null} environmentId={thread.environment?.id ?? null} attributes={attributes} />}
      {tone === "needsYou" && entry?.inbox.length ? (
        <div className="mt-3">
          {entry.inbox.map((item) => (
            <InboxEntry key={item.id} child={thread} item={item} onDone={() => void refetch()} />
          ))}
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-1.5" data-card-actions="">
          <button
            type="button"
            onClick={() => navigate.toThread(threadId, simple && tone !== "needsYou" ? { split: true } : undefined)}
            className="min-h-11 sm:min-h-7 rounded-full bg-foreground px-3 text-[13px] font-medium text-background outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring"
          >
            {tone === "needsYou" ? "Answer" : "Open"}
          </button>
          {agent && (
            <button type="button" onClick={() => navigate.toPluginPanel("agent", { subPath: agent })} className={subtleBtn} data-card-extra="">
              See {displayName(agent)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function ArchivedCard({ threadId, attributes, simple, details, knownCode }: {
  threadId: string;
  attributes: PluginMessageDirectiveProps["attributes"];
  simple: boolean;
  details: ChildDetails | undefined;
  knownCode: boolean;
}) {
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const [info, setInfo] = useState<{ title: string; environmentId: string | null } | "missing" | null>(null);
  useEffect(() => {
    let live = true;
    sdk.threads.get({ threadId })
      .then((thread) => { if (live) setInfo({ title: thread.title || "Untitled thread", environmentId: thread.environmentId }); })
      .catch(() => { if (live) setInfo("missing"); });
    return () => { live = false; };
  }, [sdk, threadId]);
  const output = useResultOutput(threadId, 0, simple && !!info && info !== "missing");
  const review = reviewDisplay(details?.reviewStage);
  const status = review?.tone ?? (details?.verification === "live" ? "live" : details?.verification === "local" ? "local" : details?.verification === "unverified" || knownCode ? "unverified" : "done");
  return (
    <div className={cardClass} data-result-card={info === "missing" ? "missing" : status}>
      {info === "missing" ? (
        <p className="text-[13px] text-muted-foreground">This helper thread was deleted.</p>
      ) : (
        <>
          <p className={`text-[13px] leading-[18px] ${status === "live" ? "text-green-700 dark:text-green-400" : "text-muted-foreground"}`}>Archived helper {toneLabel[status]}</p>
          <p className="mt-1 text-[15px] leading-[22px] font-medium">{info?.title ?? "…"}</p>
          {simple && info && <ResultLinks threadId={threadId} output={output} environmentId={info.environmentId} workspace={null} attributes={attributes} />}
          <button type="button" onClick={() => navigate.toThread(threadId, simple ? { split: true } : undefined)} className={`mt-3 ${subtleBtn}`}>Open</button>
        </>
      )}
    </div>
  );
}
