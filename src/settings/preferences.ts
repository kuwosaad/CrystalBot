import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { keys, type Choice } from "../../plugins/liquid-glass/choices";

export const CRYSTALBOT_SETTINGS_PATH = "settings";

export const commonSettings = {
  animations: {
    label: "Sidebar animations",
    description: "Animate thread lists and activity indicators. Reduced motion is respected.",
  },
  chatBubbles: {
    label: "Chat bubbles",
    description: "Put bot replies in softly tinted bubbles.",
  },
  largerText: {
    label: "Larger text",
    description: "Increase text size slightly across BB on desktop and phone.",
  },
  autoCompactBotChats: {
    label: "Compact idle bot chats",
    description: "Summarize long, idle chats that have pinned bot instructions.",
  },
} satisfies Record<string, { label: string; description: string }>;

export const commonKeys = Object.keys(commonSettings) as (keyof typeof commonSettings)[];
const glassMode = z.enum(["bundled", "companion", "disabled"]);
const glassChoices = z.partialRecord(z.enum(keys), z.boolean());
const tagged = { tags: () => ["crystalbot-settings"] };

export const crystalBotSettingsContract = defineRpcContract({
  glassPaint: {
    input: z.null(),
    output: z.object({ companionOn: z.boolean(), choices: glassChoices }).strict(),
    ...tagged,
  },
  glassOptions: {
    input: z.null(),
    output: z.object({ mode: glassMode, choices: glassChoices }).strict(),
    ...tagged,
  },
  setCommonPreference: {
    input: z.object({ key: z.enum(commonKeys), enabled: z.boolean() }).strict(),
    output: z.boolean(),
    ...tagged,
  },
  setGlassMaster: {
    input: z.object({ mode: glassMode.exclude(["disabled"]), enabled: z.boolean() }).strict(),
    output: z.boolean(),
    ...tagged,
  },
  setGlassChoice: {
    input: z.object({ mode: glassMode.exclude(["disabled"]), key: z.enum(keys), enabled: z.boolean() }).strict(),
    output: z.boolean(),
    ...tagged,
  },
});

export function readGlassChoices(values: Record<string, unknown>): Partial<Record<Choice, boolean>> {
  return Object.fromEntries(keys.flatMap(key => typeof values[key] === "boolean" ? [[key, values[key]]] : []));
}
