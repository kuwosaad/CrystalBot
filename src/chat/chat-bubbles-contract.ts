import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const chatBubblesContract = defineRpcContract({
  getChatBubbles: {
    input: z.null(),
    output: z.object({ on: z.boolean() }).strict(),
    tags: () => ["chat-bubbles"],
  },
});
