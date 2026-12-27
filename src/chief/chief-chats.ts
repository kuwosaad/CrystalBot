import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { existingThread } from "../chat/chat-menu";
import { roleChainIds } from "../bots/role-switch";

/** Each segment points to its own conversation, oldest to newest. */
export type ChiefChats = ReadonlyMap<string, readonly string[]>;

export async function indexChiefChats(kv: BbPluginApi["storage"]["kv"], roots: Iterable<string>): Promise<ChiefChats> {
  const chats = new Map<string, string[]>();
  for (const id of roots) {
    if (chats.has(id)) continue;
    const chain = await roleChainIds(kv, id);
    for (const part of chain) chats.set(part, chain);
  }
  return chats;
}

/**
 * Walks up from `threadId` to its owning Chief chat (latest segment).
 * Returns `null` only when the chat genuinely has no Chief (root, loop/limit,
 * or a confirmed missing thread). Throws on transient lookup failures so
 * callers fail closed instead of routing to another Chief.
 */
export async function owningChief(bb: BbPluginApi, chats: ChiefChats, threadId: string): Promise<string | null> {
  const seen = new Set<string>();
  let id: string | null = threadId;
  while (id && seen.size < 64 && !seen.has(id)) {
    const chain = chats.get(id);
    if (chain) return chain.at(-1)!;
    seen.add(id);
    const row = await existingThread(bb, id);
    if (!row) return null;
    id = row.parentThreadId;
  }
  return null;
}
