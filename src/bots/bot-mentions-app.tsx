import {
  experimental_usePluginId as usePluginId,
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  useBbNavigate,
  useComposer,
  type ComposerMention,
} from "@get-bb/plugin-sdk/app";
import { useMemo, useState } from "react";
import { BotMentionPicker, NewRoleMentionPicker } from "./bot-mention-picker";
import { AgentAvatar, type AvatarDotInfo } from "../appearance/avatar-motion";
import {
  BOT_MENTION_PROVIDER,
  MAX_FORWARD_ATTACHMENTS,
  botMentionsContract,
  parseBotMentionId,
  recentMentionResults,
  type BotMentionAttachmentSummary,
  type BotMentionResult,
  type MentionAttachmentGrant,
  type PendingMentionConfirmation,
} from "./bot-mentions-contract";
import { isMentionsFeatureOn, useMentionsCompanionState } from "./mentions-companion";
import { useMotionLevel } from "../appearance/motion";
import { PrivacyUnavailable } from "../team/parent-board-app";
import { AgentResultCard } from "../activity/result-cards-app";
import { useRoleAvatars } from "./role-avatars-app";
import { useRoles } from "../interface/simple-mode-app";

const RECIPIENT_DOT: AvatarDotInfo = { color: "#94a3b8", label: "Bot", tone: "idle" };

function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function extractMentionedBotRoles(mentions: readonly ComposerMention[], pluginId: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const mention of mentions) {
    if (mention.kind !== "plugin" || mention.pluginId !== pluginId || mention.provider !== BOT_MENTION_PROVIDER) continue;
    const name = parseBotMentionId(mention.id)?.name;
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

function AttachmentResultNote({ summary, reason }: { summary: BotMentionAttachmentSummary; reason?: string }) {
  if (summary.mode === "text-only" && summary.forwarded.length === 0 && summary.skipped.length === 0) return null;
  const parts: string[] = [];
  const fileLabel = summary.forwarded.length === 1 ? summary.forwarded[0] : `${summary.forwarded.length} files`;
  if (summary.mode === "delivery-failed") {
    parts.push(`Delivery failed for ${fileLabel}${reason ? `: ${reason}` : ""}`);
  } else if (summary.mode === "submitted") {
    parts.push(`Sent with ${fileLabel} (unconfirmed)`);
  } else if (summary.mode === "forwarded" && summary.forwarded.length > 0) {
    parts.push(`Confirmed delivered: ${fileLabel}`);
  } else if (summary.forwarded.length > 0) {
    parts.push(`Sent with ${fileLabel} (unconfirmed)`);
  }
  if (summary.skipped.length > 0) {
    parts.push(`Not shared: ${summary.skipped.map((s) => `${s.name} (${s.reason})`).join(", ")}`);
  }
  if (parts.length === 0) return null;
  return (
    <p className="px-3 pb-1 text-xs text-muted-foreground" data-mention-attachment-summary={summary.mode}>
      {parts.join(" · ")}
    </p>
  );
}

function HandoffLink({ threadId, label }: { threadId: string; label?: string }) {
  const navigate = useBbNavigate();
  return <button type="button" className="min-h-11 min-w-0 flex-1 rounded-xl bg-muted px-3 py-2 text-left text-sm [overflow-wrap:anywhere] hover:bg-accent"
    data-handoff-link="" data-private-handoff={label ? "" : undefined} onClick={() => navigate.toThread(threadId)}>
    {label ? "Open private chat with " + label : "Open chat"}
  </button>;
}

export function BotMentionResults({ results, onDismiss, retry }: { results: BotMentionResult[]; onDismiss?: (result: BotMentionResult) => void; retry?: () => Promise<unknown> }) {
  const recent = recentMentionResults(results);
  const latest = recent.at(-1)?.requestId;
  const earlier = recent.filter(r => r.requestId !== latest && r.threadId && r.state === "started" && !r.reason && !r.attachments && !r.privacyUnavailable);
  function card(result: BotMentionResult) {
    return <div key={`${result.requestId}:${result.role}`} className={result.privateHandoff || result.unknownRole ? "flex flex-wrap items-center gap-1" : undefined}>
      {result.threadId && result.privacyUnavailable
        ? <PrivacyUnavailable threadId={result.threadId} retry={retry ?? (async () => undefined)} />
        : result.threadId
        ? result.privateHandoff || result.unknownRole
          ? <HandoffLink threadId={result.threadId} label={result.unknownRole ? undefined : result.label || result.role} />
          : <AgentResultCard attributes={{ thread: result.threadId }} />
        : <p className="px-3 py-2 text-sm text-muted-foreground">{result.state === "starting"
          ? `${result.label || result.role} is starting…`
          : result.reason || `Your message was sent. Check ${result.label || result.role}’s tasks before retrying this unconfirmed handoff.`}</p>}
      {result.attachments && <AttachmentResultNote summary={result.attachments} reason={result.reason} />}
      {onDismiss && (
        <button
          type="button"
          className="inline-flex min-h-[44px] items-center px-3 py-2 text-xs text-muted-foreground hover:text-foreground sm:min-h-0 sm:py-1 sm:pb-2"
          onClick={() => onDismiss(result)}
          aria-label={`Dismiss ${result.label || result.role} result`}
        >
          Dismiss
        </button>
      )}
    </div>;
  }
  return <div className="max-h-[45dvh] overflow-y-auto" aria-live="polite" aria-label="Mentioned bots">
    {recent.filter(result => !earlier.includes(result)).map(card)}
    {earlier.length > 0 && <details key={latest}>
      <summary className="min-h-11 cursor-pointer px-3 py-3 text-sm text-muted-foreground">Earlier requests ({earlier.length})</summary>
      {earlier.map(card)}
    </details>}
  </div>;
}

function PreSendAttachmentNotice({ threadId }: { threadId: string }) {
  const policyQuery = useRpcQuery({ contract: botMentionsContract, method: "getMentionAttachmentPolicy", input: { threadId } });
  const policy = policyQuery.data;
  const blocked = policy && !policy.allowed;
  return (
    <div
      className="mx-2 mb-1.5 rounded-xl border border-border bg-card/95 px-3 py-2 text-xs text-muted-foreground"
      data-mention-presend-notice="true"
    >
      {blocked
        ? (policy.reason || "Attachments stay in this chat. Mentioned bots will run text-only.")
        : "Text-only by default — after you send, pick which mentioned bots get each attached file (or start text-only)."}
    </div>
  );
}

function PendingConfirmationCard({
  threadId,
  item,
}: {
  threadId: string;
  item: PendingMentionConfirmation;
}) {
  const rolesQuery = useRoles();
  const avatars = useRoleAvatars();
  const motion = useMotionLevel();
  const confirmDispatch = useRpcMutation({ contract: botMentionsContract, method: "confirmMentionDispatch" });
  const cancelDispatch = useRpcMutation({ contract: botMentionsContract, method: "cancelMentionDispatch" });

  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const blockedRoles = useMemo(() => new Set(item.blockedRoles), [item.blockedRoles]);
  const roleMap = useMemo(() => new Map(rolesQuery.records.map((r) => [r.name, r])), [rolesQuery.records]);
  const duplicateDisplayNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rolesQuery.records) {
      const key = (r.displayName || r.name).trim().toLocaleLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [rolesQuery.records]);

  const destinationLabel = (roleName: string) => {
    const role = roleMap.get(roleName);
    const display = role?.displayName || roleName;
    const collides = (duplicateDisplayNames.get(display.trim().toLocaleLowerCase()) ?? 0) > 1;
    return collides && display !== roleName ? `${display} (@${roleName})` : display;
  };

  function toggle(role: string, path: string) {
    const key =
      `${role}\0${path}`;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handleConfirm() {
    setBusy(true);
    setError(null);
    const byPath = new Map(item.attachments.map((a) => [a.path, a]));
    const grants: MentionAttachmentGrant[] = [];
    for (const key of selected) {
      const sep = key.indexOf("\0");
      if (sep <= 0) continue;
      const role = key.slice(0, sep);
      const path = key.slice(sep + 1);
      const att = byPath.get(path);
      grants.push({ role, path, ...(att?.name ? { name: att.name } : {}) });
    }
    try {
      const res = await confirmDispatch.mutate({ threadId, requestId: item.requestId, grants });
      if (res.blockedReason) setError(res.blockedReason);
    } catch {
      setError("Couldn’t start the mentioned bots. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel() {
    setBusy(true);
    setError(null);
    try {
      await cancelDispatch.mutate({ threadId, requestId: item.requestId });
    } catch {
      setError("Couldn’t cancel this confirmation. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const sharedByRole = useMemo(() => {
    const counts = new Map<string, number>();
    for (const key of selected) {
      const role = key.slice(0, key.indexOf("\0"));
      counts.set(role, (counts.get(role) ?? 0) + 1);
    }
    return counts;
  }, [selected]);
  const totalShared = selected.size;
  const textOnlyRoles = item.roles.filter((r) => !sharedByRole.has(r));

  return (
    <div
      className="mx-2 mb-1.5 rounded-xl border border-border bg-card/95 px-3 py-2.5 text-xs text-foreground shadow-sm"
      data-mention-attachment-panel="true"
      data-mention-request-id={item.requestId}
      aria-label="Share attachments with mentioned bots"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-foreground">
          Share attachments with mentioned bots?
        </span>
        <span
          className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
          data-mention-attachment-mode={totalShared > 0 ? "opt-in" : "text-only"}
        >
          {totalShared > 0 ? `${totalShared} selected to share` : "Text-only by default"}
        </span>
      </div>
      {item.snippet && (
        <p className="mt-1 truncate text-[11px] text-muted-foreground" title={item.snippet}>
          Message ({new Date(item.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}): “{item.snippet}”
        </p>
      )}
      <div className="mt-2 space-y-2">
        {item.roles.map((roleName) => {
          const role = roleMap.get(roleName);
          const label = destinationLabel(roleName);
          const avatarRecord = avatars.avatarFor(roleName);
          const roleBlocked = blockedRoles.has(roleName);
          const full = (sharedByRole.get(roleName) ?? 0) >= MAX_FORWARD_ATTACHMENTS;
          return (
            <div key={roleName} className="rounded-lg border border-border/70 bg-muted/30 px-2.5 py-2" data-mention-recipient={roleName}>
              <div className="flex items-center gap-2">
                <AgentAvatar
                  name={roleName}
                  dot={RECIPIENT_DOT}
                  color={role?.color}
                  eyes={role?.eyes}
                  shape={role?.shape}
                  eyeColor={role?.eyeColor}
                  avatar={motion === "full" ? avatarRecord?.dataUrl : avatarRecord?.stillDataUrl ?? undefined}
                  avatarStill={avatarRecord?.stillDataUrl}
                  size={20}
                />
                <span className="font-medium text-foreground">Send to {label}</span>
                {roleBlocked && (
                  <span className="text-[11px] text-muted-foreground">· Private bot (text-only)</span>
                )}
              </div>
              {!roleBlocked && (
                <div className="mt-1.5 space-y-1">
                  {full && item.attachments.length > MAX_FORWARD_ATTACHMENTS &&
                    <p className="text-muted-foreground">Choose up to {MAX_FORWARD_ATTACHMENTS} files per bot.</p>}
                  {item.attachments.map((att) => {
                    const checked = selected.has(`${roleName}\0${att.path}`);
                    const sizeText = formatSize(att.sizeBytes);
                    const kindLabel = att.type === "localImage" ? "Image" : att.type === "image" ? "URL" : "File";
                    return (
                      <label
                        key={att.path}
                        className={`flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-md px-1.5 py-1 text-xs sm:min-h-[30px] ${
                          att.issue || (full && !checked) ? "cursor-not-allowed opacity-60" : "hover:bg-accent/50"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={Boolean(att.issue) || busy || (full && !checked)}
                          onChange={() => toggle(roleName, att.path)}
                          aria-label={`Share ${att.name} with ${label}`}
                          className="h-4 w-4 shrink-0 rounded border-border accent-foreground"
                        />
                        <span className="min-w-0 flex-1 truncate text-foreground">
                          {att.name}
                        </span>
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {att.issue ? att.issue : [kindLabel, sizeText].filter(Boolean).join(" · ")}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {totalShared > 0 && (
        <p className="mt-2 text-[11px] text-muted-foreground" data-mention-attachment-confirmation="true">
          Will deliver selected files to{" "}
          {[...sharedByRole.entries()].map(([r, n]) => `${destinationLabel(r)} (${n})`).join(", ")}
          {textOnlyRoles.length > 0
            ? `. ${textOnlyRoles.map((r) => destinationLabel(r)).join(", ")} ${textOnlyRoles.length === 1 ? "stays" : "stay"} text-only.`
            : "."}
        </p>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleConfirm()}
          data-mention-confirm-btn="true"
          className="inline-flex min-h-[44px] items-center rounded-lg bg-foreground px-3 py-1.5 text-xs font-medium text-background hover:opacity-90 disabled:opacity-50 sm:min-h-[32px]"
        >
          {busy ? "Starting…" : totalShared > 0 ? `Start with ${totalShared} shared ${totalShared === 1 ? "file" : "files"}` : "Start text-only"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleCancel()}
          data-mention-cancel-btn="true"
          className="inline-flex min-h-[44px] items-center rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50 sm:min-h-[32px]"
        >
          Cancel
        </button>
      </div>
      {error && <p role="alert" className="mt-1.5 text-xs text-destructive">{error}</p>}
    </div>
  );
}

export function BotMentionsBanner() {
  const { scope, draft, key } = useComposer();
  const pluginId = usePluginId();
  const companion = useMentionsCompanionState();

  const mentionedRoles = useMemo(
    () => extractMentionedBotRoles(draft.mentions, pluginId),
    [draft.mentions, pluginId],
  );
  const showPicker = isMentionsFeatureOn(companion, "picker") && (mentionedRoles.length > 1 || draft.text.includes("@"));
  if (scope.kind === "new-thread" && showPicker) return <NewRoleMentionPicker key={key} selected={mentionedRoles} />;
  if (scope.kind !== "thread") return null;

  const showPreSendNotice = isMentionsFeatureOn(companion, "dispatch")
    && isMentionsFeatureOn(companion, "attachmentForwarding")
    && mentionedRoles.length > 0
    && draft.attachments.length > 0;
  const showPending = isMentionsFeatureOn(companion, "dispatch")
    && isMentionsFeatureOn(companion, "attachmentForwarding");
  const showResults = isMentionsFeatureOn(companion, "resultBanner");

  if (!showPicker && !showPreSendNotice && !showPending && !showResults) return null;
  return (
    <>
      {showPicker && <BotMentionPicker key={`picker:${scope.threadId}`} source={{ threadId: scope.threadId }} selected={mentionedRoles} />}
      {showPreSendNotice && <PreSendAttachmentNotice threadId={scope.threadId} />}
      {showPending && <ThreadPendingConfirmations key={`pending:${scope.threadId}`} threadId={scope.threadId} />}
      {showResults && <ThreadBotMentions key={
        scope.threadId} threadId={scope.threadId} />}
    </>
  );
}

function ThreadPendingConfirmations({ threadId }: { threadId: string }) {
  const query = useRpcQuery({ contract: botMentionsContract, method: "pendingMentionConfirmations", input: { threadId } });
  if (!query.data?.length) return null;
  return (
    <div className="max-h-[50dvh] overflow-y-auto" aria-label="Pending attachment confirmations">
      {query.data.map((item) => (
        <PendingConfirmationCard key={
          item.requestId} threadId={threadId} item={item} />
      ))}
    </div>
  );
}

function ThreadBotMentions({ threadId }: { threadId: string }) {
  const companion = useMentionsCompanionState();
  const showStarting = isMentionsFeatureOn(companion, "startingIndicator");
  const showDismiss = isMentionsFeatureOn(companion, "dismissal");
  const query = useRpcQuery({ contract: botMentionsContract, method: "botMentionResults", input: { threadId } });
  const dismiss = useRpcMutation({ contract: botMentionsContract, method: "dismissBotMention" });
  const [error, setError] = useState<string | null>(null);
  const visible = query.data?.filter((item) => showStarting || item.state !== "starting");
  if (!visible?.length) return null;
  return <>
    <BotMentionResults results={visible} retry={() => query.refetch()} onDismiss={showDismiss ? (result) => {
      setError(null);
      void dismiss.mutate({ threadId, requestId: result.requestId, role: result.role }).catch(() => setError("Couldn't dismiss the result. Try again."));
    } : undefined} />
    {error && <p role="alert" className="px-3 text-sm text-muted-foreground">{error}</p>}
  </>;
}
