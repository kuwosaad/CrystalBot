import {
  experimental_useRpcQuery as useRpcQuery,
  type PluginAppBuilder,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { BotAvatarView, type AvatarDotInfo } from "../appearance/avatar-motion";
import {
  MAX_MENTION_ICON_SLOTS,
  MENTION_ICON_FALLBACK,
  botMentionsContract,
  mentionIconName,
} from "./bot-mentions-contract";
import {
  MENTIONS_COMPANION,
  isMentionsFeatureOn,
  mentionsCompanionContract,
  useMentionsCompanionState,
} from "./mentions-companion";
import { useMotionLevel, type MotionLevel } from "../appearance/motion";
import { useRoleAvatars } from "./role-avatars-app";
import type { RoleAvatarRecord } from "./role-avatars-contract";
import { useRoles } from "../interface/simple-mode-app";
import type { RoleRecord } from "../team/team";

export interface MentionIconStoreSnapshot {
  slotToRole: Record<string, string>;
  rolesByName: ReadonlyMap<string, RoleRecord>;
  avatars: Record<string, RoleAvatarRecord>;
  motion: MotionLevel;
  animatedIcons: boolean;
}

const MENTION_IDLE_DOT: AvatarDotInfo = { color: "#94a3b8", label: "Bot", tone: "idle" };

let storeSnapshot: MentionIconStoreSnapshot = {
  slotToRole: {},
  rolesByName: new Map(),
  avatars: {},
  motion: "full",
  animatedIcons: true,
};

const storeListeners = new Set<() => void>();

export function setMentionIconStoreSnapshot(next: MentionIconStoreSnapshot) {
  storeSnapshot = next;
  for (const listener of storeListeners) listener();
}

export function resetMentionIconStoreForTests() {
  setMentionIconStoreSnapshot({
    slotToRole: {},
    rolesByName: new Map(),
    avatars: {},
    motion: "full",
    animatedIcons: true,
  });
}

function subscribeStore(listener: () => void) {
  storeListeners.add(listener);
  return () => { storeListeners.delete(listener); };
}

function getStoreSnapshot(): MentionIconStoreSnapshot {
  return storeSnapshot;
}

function FallbackBotGlyph({ className }: { className?: string }) {
  return (
    <span
      className={className}
      data-mention-bot-fallback="true"
      aria-hidden="true"
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        ...(className ? {} : { minWidth: 16, minHeight: 16, width: 16, height: 16 }),
      }}
    >
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ width: "100%", height: "100%" }}>
        <path d="M12 8V4H8" />
        <rect width="16" height="12" x="4" y="8" rx="2" />
        <path d="M2 14h2" />
        <path d="M20 14h2" />
        <path d="M15 13v2" />
        <path d="M9 13v2" />
      </svg>
    </span>
  );
}

export function MentionBotAvatarIcon({ slot, className, recipient, size }: {
  slot?: number; className?: string; recipient?: RoleRecord; size?: number;
}) {
  const snapshot = useSyncExternalStore(subscribeStore, getStoreSnapshot, getStoreSnapshot);
  const roleName = snapshot.slotToRole[String(slot)];
  const role = recipient ?? (roleName ? snapshot.rolesByName.get(roleName) : undefined);
  if (!snapshot.animatedIcons || !role) {
    return <FallbackBotGlyph className={className} />;
  }
  const avatarRecord = snapshot.avatars[role.name.trim().toLocaleLowerCase()] ?? null;
  // When motion is reduced or off and no static still exists, never pass a potentially
  // animated custom image URL (e.g. uploaded GIF/WebP) — fall back to the static native
  // expressive bot matching this role's color, shape, and eyes.
  const safeAvatar = snapshot.motion === "full"
    ? avatarRecord?.dataUrl
    : avatarRecord?.stillDataUrl ?? undefined;
  const explicitSize = size ?? (className ? undefined : 18);
  const avatarSize = size ?? 14;
  return (
    <span
      className={className}
      data-mention-bot-icon="true"
      data-mention-bot-role={role.name}
      data-mention-bot-slot={slot}
      aria-hidden="true"
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        ...(explicitSize !== undefined
          ? { minWidth: explicitSize, minHeight: explicitSize, width: explicitSize, height: explicitSize }
          : {}),
        verticalAlign: "middle",
        lineHeight: 0,
        overflow: "visible",
      }}
    >
      <BotAvatarView
        name={role.name}
        dot={MENTION_IDLE_DOT}
        color={role.color}
        eyes={role.eyes}
        shape={role.shape}
        eyeColor={role.eyeColor}
        avatar={safeAvatar}
        avatarStill={avatarRecord?.stillDataUrl}
        motion={snapshot.motion}
        size={avatarSize}
      />
    </span>
  );
}

/**
 * Mounted once in experimental_appOverlay inside the plugin's React tree.
 * Keeps the external icon store synced with live roles, custom animated avatars,
 * motion preferences, and hotz-mentions companion ownership meta tags.
 */
export function BotMentionIconSync() {
  const rolesQuery = useRoles();
  const avatars = useRoleAvatars();
  const motion = useMotionLevel();
  const companion = useMentionsCompanionState();
  const slotsQuery = useRpcQuery({ contract: botMentionsContract, method: "botMentionIconSlots", input: null });
  const installedQuery = useRpcQuery({ contract: mentionsCompanionContract, method: "getMentionsCompanionInstalled", input: null });

  const animatedIcons = isMentionsFeatureOn(companion, "animatedIcons");

  useEffect(() => {
    const list = rolesQuery.records;
    const rolesByName = new Map(list.map((role) => [role.name, role]));
    setMentionIconStoreSnapshot({
      slotToRole: slotsQuery.data ?? {},
      rolesByName,
      avatars: avatars.map,
      motion,
      animatedIcons,
    });
  }, [rolesQuery.records, slotsQuery.data, avatars.map, motion, animatedIcons]);

  const installed = installedQuery.data?.installed;
  const metaEl = installed === undefined
    ? <meta name={MENTIONS_COMPANION.loadingMeta} content="1" />
    : installed
      ? <meta name={MENTIONS_COMPANION.hostMeta} content="1" />
      : <meta name={MENTIONS_COMPANION.absentMeta} content="1" />;

  return typeof document !== "undefined" && document.head
    ? createPortal(
      <>
        {metaEl}
        <style data-hotz-mention-icon-fit="1">{`
          [data-mention-bot-icon="true"] > span,
          [data-mention-bot-icon="true"] img[data-custom-avatar="true"],
          [data-mention-bot-icon="true"] svg {
            width: 100% !important;
            height: 100% !important;
          }
        `}</style>
      </>,
      document.head,
    )
    : null;
}

export function registerBotMentionIcons(app: PluginAppBuilder) {
  app.experimental_icons.register({
    name: MENTION_ICON_FALLBACK,
    component: FallbackBotGlyph,
  });
  for (let slot = 0; slot < MAX_MENTION_ICON_SLOTS; slot += 1) {
    const slotIndex = slot;
    const SlotIcon = ({ className }: { className?: string }) => (
      <MentionBotAvatarIcon slot={slotIndex} className={className} />
    );
    SlotIcon.displayName = `MentionBotIcon_${slotIndex}`;
    app.experimental_icons.register({
      name: mentionIconName(slotIndex),
      component: SlotIcon,
    });
  }
}
