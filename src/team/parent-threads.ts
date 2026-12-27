import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { newThreadRequest } from "../bots/role-chat";

/**
 * A parent thread is a coordinator: it watches the user's other threads,
 * reports on them in plain words, and hands out work to helper threads.
 * The plugin remembers which threads are parents so a thread the user
 * started by hand can be marked one too.
 */

const threadId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const sectionId = threadId.nullable();

export const PARENT_THREAD_TITLE = "Chief";
export const PARENT_CHAT_PATH = "new-parent-chat";
/** Seeded on threads this plugin starts so later versions can recognise and upgrade them. */
export const PARENT_THREAD_METADATA = { role: "parent-thread", promptVersion: 14 } as const;

export const parentThreadContract = defineRpcContract({
  listParentThreads: {
    input: z.null(),
    output: z.array(threadId),
    tags: () => ["parent-threads"],
  },
  setParentThread: {
    input: z.object({ threadId, isParent: z.boolean() }).strict(),
    output: z.object({ threadId, isParent: z.boolean() }).strict(),
  },
  startParentThread: {
    input: z.object({ request: newThreadRequest, sectionId: sectionId.optional() }).strict(),
    output: z.object({ threadId }).strict(),
  },
});

export const PARENT_THREAD_PROMPT = `You are Chief, the single coordinator for the user's work. Answer small questions yourself. Check open work before delegating. Give each helper a clear goal, scope, evidence and finish criteria. Use bb team spawn for new work, bb team tell to continue the same job and bb team loop start for multi-step code, draft or research work. Keep one coordinator. Use bb team ask for decisions only the user can make. Track pending answers and recheck the situation before acting on a delayed reply. Answer progress requests and combine helper results into one verified answer for the user.
`;
