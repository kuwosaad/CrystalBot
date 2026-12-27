import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const stateSchema = z.object({
  note: z.string().max(6000),
  coverage: z.record(z.string(), z.number().int().nonnegative()),
  incomplete: z.boolean(),
});
export type ThreadState = z.infer<typeof stateSchema>;

type Dependencies = {
  resolveRoot: (threadId: string) => Promise<string | null>;
  shouldTrack: (threadId: string, rootId: string) => Promise<boolean>;
};

const KEY = "thread-state:";
const LIMIT = 6000;
const sections = ["Now", "Decisions", "Open", "Exact references", "Preferences"] as const;
type Section = typeof sections[number];
type Entry = { section: Section; text: string };

function classify(text: string): Section {
  if (/\b(prefer|preference|always|never|don't|do not)\b/i.test(text)) return "Preferences";
  if (/\b(decided|decision|agreed|chose|chosen)\b/i.test(text)) return "Decisions";
  if (/\b(todo|waiting|blocked|remaining|next|need to|must)\b/i.test(text)) return "Open";
  return "Now";
}

function extract(text: string): Entry[] {
  const lines = text.split(/\n+/).map((line) => line.trim()).filter(Boolean).slice(0, 40);
  const entries: Entry[] = [];
  for (const line of lines) {
    const trimmed = line.slice(0, 500);
    entries.push({ section: classify(trimmed), text: trimmed });
    const refs = line.match(/https?:\/\/[^\s<>"`]+|(?:~\/|\/)[\w./~%+@:-]+|\bthr_[A-Za-z0-9_-]+\b|`[^`\n]{1,200}`/g) ?? [];
    for (const ref of refs.slice(0, 8)) entries.push({ section: "Exact references", text: ref });
  }
  return entries;
}

function parseEntries(note: string): Entry[] {
  let section: Section = "Now";
  const entries: Entry[] = [];
  for (const line of note.split("\n")) {
    const name = sections.find((value) => line === `## ${value}`);
    if (name) section = name;
    else if (line.startsWith("- ") && line !== "- None captured") entries.push({ section, text: line.slice(2) });
  }
  return entries;
}

function buildNote(entries: Entry[], coverage: Record<string, number>, incomplete: boolean): string {
  // Keep each section bounded separately, favoring newer observations.
  const body = sections.map((section) => {
    const unique = [...new Set(entries.filter((entry) => entry.section === section).map((entry) => entry.text))];
    const budget = section === "Exact references" ? 1600 : 950;
    const selected: string[] = [];
    let size = 0;
    for (const item of unique.reverse()) {
      if (size + item.length + 3 > budget) continue;
      selected.unshift(item);
      size += item.length + 3;
    }
    return `## ${section}\n${selected.map((item) => `- ${item}`).join("\n") || "- None captured"}`;
  }).join("\n\n");
  const covered = Object.entries(coverage).map(([id, seq]) => `${id}: ${seq}`).join(", ");
  return `${body}\n\n## Covers up to\n${covered || "None"}${incomplete ? "\nSome earlier messages were not captured." : ""}`.slice(0, LIMIT);
}

/** Opt-in only. No model calls or background threads are created. */
export function registerThreadState(bb: BbPluginApi, deps: Dependencies) {
  const pending = new Map<string, Promise<ThreadState | null>>();
  async function read(rootId: string): Promise<ThreadState | null> {
    if (!idSchema.safeParse(rootId).success) return null;
    const parsed = stateSchema.safeParse(await bb.storage.kv.get<unknown>(KEY + rootId));
    return parsed.success ? parsed.data : null;
  }
  async function update(threadId: string, rootId: string): Promise<ThreadState | null> {
    const previous = await read(rootId);
    const readPage = (cursor?: { anchorId: string; anchorSeq: number }) => bb.sdk.threads.timeline({
      threadId, segmentLimit: "100", includeNestedRows: "true",
      ...(cursor ? { beforeAnchorId: cursor.anchorId, beforeAnchorSeq: String(cursor.anchorSeq) } : {}),
    });
    type Row = Awaited<ReturnType<typeof readPage>>["rows"][number];
    const messages = (row: Row): Extract<Row, { kind: "conversation" }>[] => {
      if (row.kind === "turn") return row.children?.flatMap(messages) ?? [];
      return row.kind === "conversation" && (row.role === "assistant" || row.initiator === "user") ? [row] : [];
    };
    const lastSeq = previous?.coverage[threadId] ?? 0;
    let page = await readPage();
    const rows = page.rows.flatMap(messages);
    let cursor = page.timelinePage.olderCursor;
    for (let pages = 1; cursor && cursor.anchorSeq > lastSeq && pages < 10; pages++) {
      page = await readPage(cursor);
      rows.push(...page.rows.flatMap(messages));
      const older = page.timelinePage.olderCursor;
      if (older?.anchorId === cursor.anchorId && older.anchorSeq === cursor.anchorSeq) break;
      cursor = older;
    }
    const fresh = [...new Map(rows.filter((row) => row.sourceSeqEnd > lastSeq)
      .map((row) => [row.sourceSeqEnd, row])).values()].sort((a, b) => a.sourceSeqEnd - b.sourceSeqEnd);
    if (!fresh.length) return previous;
    const coverage = { ...previous?.coverage, [threadId]: fresh[fresh.length - 1].sourceSeqEnd };
    const incomplete = !!previous?.incomplete || !!(cursor && cursor.anchorSeq > lastSeq);
    const entries = [...parseEntries(previous?.note ?? ""), ...fresh.flatMap((row) => extract(row.text))];
    const note = buildNote(entries, coverage, incomplete);
    const state = { note, coverage, incomplete };
    await bb.storage.kv.set(KEY + rootId, state);
    try {
      const location = await bb.sdk.threads.storageLocation({ threadId: rootId });
      const rootPath = location.storageRootPath.replace(/[\\/]+$/, "");
      if (!rootPath) throw new Error("Thread storage root is empty");
      await bb.sdk.files.write({ hostId: location.hostId, rootPath, path: `${rootPath}/hotz-thread-state.md`, content: note, createParents: true });
    } catch (error) {
      bb.log.warn(`Couldn’t write bot state file for ${rootId}: ${String(error)}`);
    }
    return state;
  }
  async function refresh(threadId: string): Promise<ThreadState | null> {
    if (!idSchema.safeParse(threadId).success) return null;
    const rootId = await deps.resolveRoot(threadId);
    if (!idSchema.safeParse(rootId).success || !rootId || !(await deps.shouldTrack(threadId, rootId))) return null;
    const prior = pending.get(rootId);
    const task = (prior ? prior.catch(() => null) : Promise.resolve(null)).then(() => update(threadId, rootId));
    pending.set(rootId, task);
    try { return await task; } finally { if (pending.get(rootId) === task) pending.delete(rootId); }
  }
  bb.events.on("thread.idle", ({ thread }) => {
    void refresh(thread.id).catch((error: unknown) => bb.log.warn(`Thread state update failed for ${thread.id}: ${String(error)}`));
  });
  return { read, refresh };
}
