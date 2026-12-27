import type { BbPluginApi, MessageDispatchHookContext } from "@get-bb/plugin-sdk";
import { captureEnabled } from "../memory/titan-capture";
import { botHandoffsContract, type BotHandoff } from "./bot-handoffs-contract";
import { boardPrivacy } from "./parent-board-privacy";
import { roleIdentity, type RoleRecord } from "./team";
import type { TeamStore } from "./team-store";

export function registerBotHandoffs(bb: BbPluginApi, team: TeamStore, isPrivate: (role: RoleRecord) => Promise<boolean>) {
  // A claimed row vanishes from queue.list before its request is appended.
  // Keep only delivery metadata for this activation, never message content.
  const receipts = new Map<string, { sender: string | null; at: number }>();
  const queued = new Map<string, number>();
  const dispatches = new Map<string, number>();
  function remember(threadId: string, seq: number, sender: string | null, at: number) {
    receipts.set(`${threadId}~${seq}`, { sender, at });
    // A UI refresh failure must never make a successful send look rejected.
    try { bb.rpc.experimental_invalidate(["bot-deliveries"]); } catch { /* refresh on next read */ }
  }

  // Direct sends have no queue entry. BB returns the exact request sequence.
  // Capture the start before yielding, even if BB ends up queueing the send.
  const send: typeof bb.sdk.threads.send = async args => {
    const at = Date.now();
    const result = await bb.sdk.threads.send(args);
    if (args.senderThreadId) {
      if (result.delivery === "sent" && result.messageSequence != null)
        remember(args.threadId, result.messageSequence, args.senderThreadId, at);
      if (result.delivery === "queued" && result.queuedMessage)
        queued.set(result.queuedMessage.id, at);
    }
    return result;
  };

  function beforeDispatch({ queuedMessages }: MessageDispatchHookContext) {
    for (const row of queuedMessages) dispatches.delete(row.id);
    if (queuedMessages.length !== 1) return;
    const [entry] = queuedMessages;
    if (entry.systemNotice?.kind.startsWith("child-") || queued.has(entry.id))
      dispatches.set(entry.id, Date.now());
  }
  function forget(id: string) {
    queued.delete(id);
    dispatches.delete(id);
  }
  bb.events.on("message.cancelled", ({ entry }) => forget(entry.id));
  bb.events.on("message.queued", ({ entry }) => { dispatches.delete(entry.id); });
  bb.events.on("message.dispatched", async ({ entry }) => {
    const started = dispatches.get(entry.id);
    const child = entry.systemNotice?.kind.startsWith("child-");
    const at = child ? entry.createdAt : queued.get(entry.id);
    forget(entry.id);
    if (started === undefined || at === undefined || at > started) return;
    // BB consumes a claimed row and appends its request atomically. The
    // settlement has no sequence, so require exactly one request in this
    // dispatch window. Concurrent or grouped requests are ambiguous.
    const end = Date.now();
    const [event, previous] = await bb.sdk.threads.events.list({
      threadId: entry.threadId, types: ["client/turn/requested"], order: "desc", limit: "2",
    }).catch(() => []);
    if (event?.type !== "client/turn/requested" || !(event.createdAt >= started && event.createdAt <= end) ||
        (previous && previous.createdAt >= started) || event.data.inputGroups?.length) return;
    if (child ? event.data.systemMessageKind !== entry.systemNotice?.kind
      : !entry.senderThreadId || entry.senderThreadId !== event.data.senderThreadId) return;
    remember(entry.threadId, event.seq, child ? null : entry.senderThreadId, at);
  });

  bb.rpc.register(botHandoffsContract, {
    async botHandoffs({ keys }) {
      const chief = await team.coordinatorRole() ?? await team.legacyChiefProfile();
      const { publicRole } = boardPrivacy(team, isPrivate, id => captureEnabled(bb, id), chief);

      async function read(key: string): Promise<BotHandoff[]> {
        const [threadId, part, linked] = key.split("~");
        const assignment = async () => {
          const route = await team.assignment(threadId);
          if (!route) return [];
          const [sender, recipient] = await Promise.all([publicRole(route.caller), publicRole(threadId)]);
          if (!sender || !recipient || sender.name === recipient.name ||
            roleIdentity(sender) !== route.from || roleIdentity(recipient) !== route.to) return [];
          return [{ from: sender.name, to: recipient.name, action: route.action }];
        };
        if (part === "task") return assignment();

        // Only the exact request behind this rendered message can identify its sender.
        // Never parse a quoted "[bb message ...]" prefix, title, prompt or output.
        const seq = Number(part);
        const [event] = await bb.sdk.threads.events.list({ threadId, afterSeq: String(seq - 1), order: "asc", limit: "1" });
        if (event?.seq !== seq || event.type !== "client/turn/requested" || event.data.inputGroups?.length) return [];
        const { initiator, source, senderThreadId, systemMessageKind: kind, systemMessageSubject: subject } = event.data;
        if (!linked && source === "spawn" && initiator === "user" && seq === 1) return assignment();
        if (!Number.isFinite(event.createdAt)) return [];
        const senders = new Map<string, BotHandoff["action"]>();
        // Incident digests carry the affected helper's ID for deduplication.
        // Both those notices and real team tells come from this plugin.
        if (initiator === "agent" && senderThreadId && event.data.input?.length &&
          !event.data.input.some(part => part.visibility === "agent-only")) {
          senders.set(senderThreadId, "Message");
        }
        if (initiator === "system" && kind?.startsWith("child-")) {
          if (subject?.kind === "thread") senders.set(subject.threadId, kind === "child-completed" ? "Reply" : "Update");
          if (subject?.kind === "thread-batch") {
            for (const row of subject.outcomes ?? []) senders.set(row.threadId, row.status === "completed" ? "Reply" : "Update");
          }
        }
        // A native link depicts the current public bot of the destination.
        // Keep this separate from historical handoff attribution and receipts.
        if (linked) {
          if (senders.get(linked) !== "Message") return [];
          const [sender, recipient] = await Promise.all([publicRole(linked), publicRole(threadId)]);
          return sender && recipient ? [{ from: sender.name, to: recipient.name, action: "Message" }] : [];
        }
        if (!senders.size) return [];
        const recipient = await publicRole(threadId, event.createdAt);
        if (!recipient) return [];
        const rows: BotHandoff[] = [];
        const receipt = receipts.get(key);
        for (const [id, action] of senders) {
          const sentAt = receipt?.sender === (action === "Message" ? id : null) ? receipt.at : null;
          const sender = await publicRole(id, event.createdAt, sentAt);
          if (sender && sender.name !== recipient.name) rows.push({ from: sender.name, to: recipient.name, action });
        }
        return rows;
      }
      return Object.fromEntries(await Promise.all(keys.map(async key => [key, await read(key).catch(() => [])])));
    },
  });
  return { send, beforeDispatch };
}
