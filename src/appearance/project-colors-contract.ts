import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { projectColorPalette, type ProjectColorName } from "./project-colors";

const projectId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const colorKey = z.union([projectId, z.string().regex(/^section:[A-Za-z0-9_-]{1,128}$/)]);
const colorName = z.enum(projectColorPalette.map((color) => color.name) as [ProjectColorName, ...ProjectColorName[]]);

export const projectColorContract = defineRpcContract({
  listProjectColors: {
    input: z.null(),
    output: z.record(colorKey, colorName),
    tags: () => ["project-colors"],
  },
  setProjectColor: {
    input: z.object({ projectId: colorKey, colorName: colorName.nullable() }).strict(),
    output: z.object({ projectId: colorKey, colorName: colorName.nullable() }).strict(),
  },
});
