import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Firing } from "./index";
import { classify, typed } from "./rules";

// Correct predictions / firings on the 219-message development set.
// These describe the rules, not this week's message volume.
const calibration = {
  correct: [4, 4], chase: [5, 5], show: [5, 5], continue: [6, 7], simplify: [13, 14],
} as const;

const day = 86400000;
function monday(time: number) {
  const date = new Date(time + 330 * 60000);
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  return date.toISOString().slice(0, 10);
}

export async function score(bb: BbPluginApi, access: (id: string) => Promise<string | null>, days: number) {
  if (!Number.isInteger(days) || days < 1 || days > 365) throw Error("Use 1–365 days.");
  const since = Date.now() - day * days;
  const weeks = new Map<string, ReturnType<typeof empty>>();
  function empty() {
    return { messages: 0, groups: { correct: 0, chase: 0, simplify: 0, show: 0, continue: 0 }, fires: { short: 0, picture: 0, stop: 0 } };
  }
  function week(time: number) {
    const key = monday(time);
    if (!weeks.has(key)) weeks.set(key, empty());
    return weeks.get(key)!;
  }
  const threads = bb.sdk.threads;
  const eligible = new Set<string>();
  for (let offset = 0; ; offset += 100) {
    const page = await threads.list({ offset, limit: 100, includeHidden: false });
    for (const thread of page) {
      const threadId = thread.id;
      if (!await access(threadId).catch(() => null)) continue;
      eligible.add(threadId);

      let beforeSeq;
      while (true) {
        const events = await threads.events.list({ threadId, beforeSeq, order: "desc", limit: "100", types: ["client/turn/requested"] });
        for (const event of events) {
          if (event.createdAt < since || event.type !== "client/turn/requested") continue;
          const text = typed(event.data);
          if (!text) continue;
          const row = week(event.createdAt);
          row.messages++;
          let group: keyof typeof row.groups | undefined = classify(text);
          // A routine approval is not a push to continue.
          if (group === "continue") {
            const recent = await threads.events.list({
              threadId, beforeSeq: String(event.seq),
              order: "desc", limit: "8", types: ["item/completed", "client/turn/requested"]
            });
            const previous = recent.find(e => e.type === "client/turn/requested" ||
              (e.type === "item/completed" && e.data.item.type === "agentMessage"));
            if (previous?.type === "item/completed" && previous.data.item.type === "agentMessage")
              group = classify(text, previous.data.item.text);
          }
          if (group) row.groups[group]++;
        }
        if (events.length < 100 || events.at(-1)!.createdAt < since) break;
        beforeSeq = String(events.at(-1)!.seq);
      }
    }
    if (page.length < 100) break;
  }
  for (const key of await bb.storage.kv.list("reflex:event:")) {
    const fire = await bb.storage.kv.get<Firing>(key);
    if (fire && fire.time >= since && eligible.has(fire.chat) && fire.result !== "claimed") week(fire.time).fires[fire.reflex]++;
  }
  return [...weeks].sort().map(([start, { messages, groups, fires }]) => ({
    start, messages, fires,
    groups: Object.fromEntries(Object.entries(calibration).map(([name, [right, fired]]) => {
      const count = groups[name as keyof typeof groups];
      const reliability = fired >= 10 && right / fired >= 0.8 ? "practice only" : "unreliable";
      return [name, { count, share: messages ? count / messages : null, reliability }];
    })),
  }));
}
