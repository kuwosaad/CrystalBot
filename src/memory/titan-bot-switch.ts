import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { RoleRecord } from "../team/team";

export const TITAN_BOT_ON_SINCE_PREFIX = "titan-bot-on-since:";
export const TITAN_BOT_OFF_SENTINEL = Number.MAX_SAFE_INTEGER;
export const titanBotOnSinceKey = (name: string) => `${TITAN_BOT_ON_SINCE_PREFIX}${name.trim().toLocaleLowerCase()}`;

export type TitanBotSwitchDeps = {
  getLegacyPrivateRole: () => Promise<string>;
  clearLegacyPrivateRole: () => Promise<void>;
  findRole: (name: string) => Promise<RoleRecord | null>;
  setRolePrivate: (roleName: string) => Promise<void>;
  now?: () => number;
};

export function createTitanBotSwitch(bb: BbPluginApi, deps: TitanBotSwitchDeps) {
  const now = deps.now ?? (() => Date.now());

  async function isBotOff(role: Pick<RoleRecord, "name" | "titanPrivate">): Promise<boolean> {
    if (role.titanPrivate === true) return true;
    const legacy = (await deps.getLegacyPrivateRole()).trim();
    return legacy !== "" && legacy.toLowerCase() === role.name.toLowerCase();
  }

  async function blockWhileOff(roleName: string): Promise<void> {
    await bb.storage.kv.set(titanBotOnSinceKey(roleName), TITAN_BOT_OFF_SENTINEL);
  }

  /**
   * Runs BEFORE changing a role's off flag (bot settings or `bb team role update`).
   * Off: writes the far-future sentinel first, then the flag is set.
   * On: writes the current time first, then the flag is cleared.
   * If the first write fails, throws so the bot's off flag stays unchanged.
   */
  async function beforeRolePrivacyChange(role: Pick<RoleRecord, "name" | "titanPrivate">, nextTitanPrivate: boolean): Promise<void> {
    if (nextTitanPrivate === true) {
      await blockWhileOff(role.name);
      return;
    }
    if (nextTitanPrivate === false) {
      const key = titanBotOnSinceKey(role.name);
      if (await isBotOff(role) || await bb.storage.kv.get<number>(key) === TITAN_BOT_OFF_SENTINEL) {
        await bb.storage.kv.set(key, Math.trunc(now()));
      }
    }
  }

  /**
   * Moves the legacy `titanPrivateRole` setting onto the matching bot's own switch,
   * then clears the old setting. If moving fails, throws before clearing so the bot
   * stays off and the setting stays in place.
   */
  async function applyLegacyRole(): Promise<void> {
    const legacyName = (await deps.getLegacyPrivateRole()).trim();
    if (!legacyName) return;
    const role = await deps.findRole(legacyName);
    if (!role) {
      bb.log.warn("The legacy private role for Memory does not match any current role.");
      return;
    }
    await deps.setRolePrivate(role.name);
    await deps.clearLegacyPrivateRole();
  }

  return {
    isBotOff,
    blockWhileOff,
    beforeRolePrivacyChange,
    applyLegacyRole,
  };
}
