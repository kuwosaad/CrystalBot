import type { BbPluginApi } from "@get-bb/plugin-sdk";

/** Prepare a chat before its first real input is released. */
export async function spawnPrivateThread(
  bb: BbPluginApi,
  request: Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0],
  options: { pause?: (threadId: string) => Promise<void>; beforeDispatch?: (threadId: string) => Promise<string | void> },
) {
  if (!options.pause && !options.beforeDispatch) return bb.sdk.threads.spawn(request);
  const { prompt, input, sendAt, ...creation } = request;
  const setup = options.pause ? "BB is preparing this private chat. Wait for the next message." : "BB is preparing this chat. Wait for the next message.";
  const thread = await bb.sdk.threads.spawn({
    ...creation, ...(options.pause ? { parentNotifications: "off" as const } : {}),
    input: [{ type: "text", mentions: [], visibility: "agent-only", text: setup }],
    sendAt: Date.now() + 24 * 60 * 60 * 1000,
  });
  try {
    await options.pause?.(thread.id);
    const preparedPrompt = await options.beforeDispatch?.(thread.id);
    const queued = await bb.sdk.threads.queuedMessages.list({ threadId: thread.id });
    const placeholder = queued.find((entry) => entry.content.some((part) => part.type === "text" && part.text === setup));
    if (!placeholder) throw new Error("BB could not prepare the first message for this private chat.");
    await bb.sdk.threads.queuedMessages.update({
      threadId: thread.id, queuedMessageId: placeholder.id, expectedUpdatedAt: placeholder.updatedAt,
      input: preparedPrompt !== undefined ? [{ type: "text", text: preparedPrompt, mentions: [] }] : input ?? [{ type: "text", text: prompt, mentions: [] }],
      ...(sendAt !== undefined && sendAt > Date.now() ? { sendAt } : {}),
    });
    if (sendAt === undefined || sendAt <= Date.now()) {
      await bb.sdk.threads.queuedMessages.send({ threadId: thread.id, queuedMessageId: placeholder.id, mode: "auto" });
    }
  } catch (error) {
    await bb.sdk.threads.archive({ threadId: thread.id }).catch(() => undefined);
    throw error;
  }
  return thread;
}
