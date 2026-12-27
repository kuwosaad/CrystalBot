import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const textScaleContract = defineRpcContract({
  getTextScale: {
    input: z.null(),
    output: z.object({ larger: z.boolean() }).strict(),
    tags: () => ["text-scale"],
  },
});
