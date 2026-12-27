import { EYE_COLOR_PATTERN } from "../appearance/eye-colors";
import { z } from "zod";
import { ROLE_EYES, ROLE_SHAPES } from "../team/team";

export const botLookSchema = z.object({
  shape: z.enum(ROLE_SHAPES).nullable(),
  eyeColor: z.string().regex(EYE_COLOR_PATTERN).nullable().optional(),
  eyes: z.enum(ROLE_EYES).nullable(),
}).strict();

export const CHIEF_LOOK_KEY = "chief:look";

export const DEFAULT_CHIEF_COLORS = { color: "obsidian", eyeColor: "ice-blue" } as const;
