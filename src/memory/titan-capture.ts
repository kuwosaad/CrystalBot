import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { pluginInstalled, TITAN_PLUGIN } from "../interface/companions";

const statusSchema = z.object({ enabled: z.boolean() }).strict();
const captureStateSchema = z.object({
  state: z.enum(["on", "chat_off", "bot_off", "saving_off", "titan_off"]),
  botName: z.string().max(128).nullable(),
}).strict();

export type TitanCaptureState = z.infer<typeof captureStateSchema>["state"];

const OFF_STATES = new Set<TitanCaptureState>(["bot_off", "chat_off", "titan_off", "saving_off"]);

/** Titan's live capture state for one chat, or null when Titan can't answer. */
export async function captureState(bb: BbPluginApi, threadId: string): Promise<TitanCaptureState | null> {
  try {
    const raw = await bb.sdk.plugins.callRpc({
      pluginId: "titan-memory",
      method: "getCaptureState",
      input: { threadId },
      outputSchema: captureStateSchema,
    });
    return captureStateSchema.parse(raw).state;
  } catch {
    return null;
  }
}

/**
 * Titan's capture setting for one chat: true or false, or null when Titan can't say. Unknown counts as off.
 * Without Titan there is no paused chat to protect, so this is true; a bot's own privacy setting is checked separately.
 */
export async function captureEnabled(bb: BbPluginApi, threadId: string): Promise<boolean | null> {
  const state = await captureState(bb, threadId);
  if (state !== null) return state === "on";
  try {
    const raw = await bb.sdk.plugins.callRpc({ pluginId: TITAN_PLUGIN, method: "getCaptureStatus", input: { threadId }, outputSchema: statusSchema });
    return statusSchema.parse(raw).enabled;
  } catch {
    return await pluginInstalled(bb, TITAN_PLUGIN) ? null : true;
  }
}

/**
 * Confirms Titan won't save for an off bot's chat without pausing the chat.
 * Lets the message through when Titan isn't installed, is switched off, or
 * reports bot_off / chat_off / titan_off / saving_off. Rejects when Titan
 * reports "on" or can't confirm while installed and running.
 */
export async function confirmTitanOff(bb: BbPluginApi, threadId: string): Promise<void> {
  try {
    const { plugins } = await bb.sdk.plugins.list();
    const titan = plugins.find((plugin) => plugin.id === "titan-memory");
    if (!titan) return;
    const status = (titan as { status?: string }).status;
    if (!titan.enabled || (status !== undefined && status !== "running")) return;
  } catch {
    // Can't verify Titan is absent or disabled; fall through to live capture state check.
  }
  const state = await captureState(bb, threadId);
  if (state !== null && OFF_STATES.has(state)) return;
  throw new Error("BB could not confirm memory saving is off for this private chat.");
}
