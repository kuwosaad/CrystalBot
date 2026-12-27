import type { BbPluginApi } from "@get-bb/plugin-sdk";

/** Read full conversation rows rather than the truncated outline previews. */
export async function readConversationContext(
  bb: BbPluginApi,
  threadId: string,
  options: { maxMessages?: number; maxMessageChars?: number; maxChars?: number } = {},
): Promise<string> {
  const maxMessages = options.maxMessages ?? 14;
  const maxMessageChars = options.maxMessageChars ?? 1500;
  const maxChars = options.maxChars ?? 24_000;
  const messages: { role: string; text: string; seq: number }[] = [];
  let cursor: { anchorId: string; anchorSeq: number } | null = null;
  const readPage = (args: { beforeAnchorId?: string; beforeAnchorSeq?: string }) => bb.sdk.threads.timeline({
    threadId, includeNestedRows: "true", segmentLimit: "20", ...args,
  });
  for (let page = 0; page < 5 && messages.length < maxMessages; page += 1) {
    const result: Awaited<ReturnType<typeof readPage>> = await readPage(
      cursor ? { beforeAnchorId: cursor.anchorId, beforeAnchorSeq: String(cursor.anchorSeq) } : {},
    );
    type Row = (typeof result.rows)[number];
    const visit = (row: Row) => {
      if (row.kind === "turn") {
        row.children?.forEach(visit);
      } else if (row.kind === "conversation" && (row.role === "assistant" || row.initiator === "user") && row.text.trim()) {
        messages.push({ role: row.role, text: row.text, seq: row.messageSeq });
      }
    };
    result.rows.forEach(visit);
    const next: { anchorId: string; anchorSeq: number } | null = result.timelinePage.olderCursor;
    if (!next || (cursor && next.anchorId === cursor.anchorId && next.anchorSeq === cursor.anchorSeq)) break;
    cursor = next;
  }
  const unique = [...new Map(messages.map((message) => [message.seq, message])).values()]
    .sort((a, b) => a.seq - b.seq).slice(-maxMessages);
  const selected: string[] = [];
  let remaining = maxChars;
  for (const message of unique.reverse()) {
    const prefix = `${message.role === "user" ? "User" : "Assistant"}: `;
    const available = Math.min(maxMessageChars, remaining - prefix.length - (selected.length ? 1 : 0));
    if (available <= 0) break;
    const text = message.text.trim();
    const clipped = text.length > available ? `${text.slice(0, Math.max(0, available - 1))}…` : text;
    const line = prefix + clipped;
    selected.unshift(line);
    remaining -= line.length + 1;
  }
  return selected.join("\n");
}
