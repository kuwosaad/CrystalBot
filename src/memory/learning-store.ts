import { createHash } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { z } from "zod";
import { conceptId, conceptLevel, lessonActions, lessonStartPrefix, learningNote, learningQuestion, learningRecord, persistedLearningRecord, type LearningRecord } from "./learning-contract";
import type { TeamStore } from "../team/team-store";

export const learningKey = (name: string) => `learning:${name.trim().toLocaleLowerCase()}`;
const emptyRecord: LearningRecord = { next: null, route: [], concepts: [], slips: [], sessions: [], parked: [] };
const now = () => new Date().toISOString();
const normalized = (text: string) => text.trim().replace(/\s+/g, " ").toLocaleLowerCase();
const dayMs = 86_400_000;

const knownSlips = [
  { id: "chain-rule-inner-factor", text: "Missing an inner factor in the chain rule" },
  { id: "sign-error", text: "Sign errors" },
  { id: "wrong-expression", text: "Testing the wrong expression" },
  { id: "integral-bounds", text: "Incorrect integral bounds" },
  { id: "measured-value-as-constant", text: "Using a measured value directly as the constant" },
] as const;

export class LearningError extends Error {
  constructor(message: string, readonly code: string) { super(message); }
}

function slipFor(text: string) {
  const key = normalized(text).replace(/[.!?]+$/, "");
  const known = knownSlips.find((slip) => slip.id === key || normalized(slip.text) === key);
  if (known) return known;
  if (key === "sign error") return knownSlips[1];
  if (/^(used|using|treating) (a|the) measured value (directly )?as the constant$/.test(key)) return knownSlips[4];
  const id = key.replace(/[^a-z0-9]+/g, "-").slice(0, 80).replace(/^-|-$/g, "");
  return { id: id || `slip-${createHash("sha256").update(key).digest("hex").slice(0, 12)}`, text };
}

function nextValue(question: string, firstMove: string, setAt: string) {
  learningQuestion.parse(question);
  if (!question.trimEnd().endsWith("?")) {
    throw new LearningError("Save the whole exercise as a question ending in ?. Put hints or intermediate steps in --first-move.", "incomplete_question");
  }
  return { question, firstMove: learningNote.parse(firstMove.trim()), setAt };
}

function setStep(record: LearningRecord, step: number, complete: boolean) {
  const selected = record.route[step - 1];
  if (!selected) throw new LearningError(`Choose a step from 1 to ${record.route.length}.`, "invalid_learning_step");
  record.route = record.route.map((entry, index) => {
    if (index + 1 === step) return { ...entry, status: "current" };
    if (entry.status === "current") return { ...entry, status: complete ? "done" : "upcoming" };
    return entry;
  });
  return { step, title: selected.title };
}

function daysSinceLastVisit(record: LearningRecord | null) {
  const last = record?.sessions.at(-1)?.date;
  return last ? Math.max(0, Math.floor((Date.now() - Date.parse(last)) / dayMs)) : null;
}

function card(enabled: boolean, record: LearningRecord | null) {
  return { enabled, next: record?.next ?? null, daysSinceLastVisit: daysSinceLastVisit(record) };
}

function park(record: LearningRecord, raw: string, date: string) {
  const question = learningQuestion.parse(raw.trim());
  const existing = record.parked.find((entry) => normalized(entry.question) === normalized(question));
  if (existing) return existing;
  const entry = { question, date };
  record.parked = [...record.parked, entry].slice(-100);
  return entry;
}

type LogInput = {
  topic: string;
  right?: string;
  noAttempt?: boolean;
  slips?: string[];
  next?: string;
  firstMove?: string;
  step?: number;
  complete?: boolean;
  source?: string;
};

export function createLearningStore(bb: BbPluginApi, team: TeamStore) {
  const kv = bb.storage.kv;

  async function get(name: string) {
    const value = await kv.get<unknown>(learningKey(name));
    return value == null ? null : learningRecord.parse(value);
  }

  async function cardForRole(name: string, enabled: boolean) {
    if (!enabled) return card(false, null);
    const value = await kv.get<unknown>(learningKey(name));
    // A damaged history field must not hide the saved question.
    const view = learningRecord.pick({ next: true, sessions: true }).extend({
      next: learningRecord.shape.next.catch(null),
      sessions: learningRecord.shape.sessions.catch([]),
    }).safeParse(value);
    return card(true, view.success ? { ...emptyRecord, ...view.data } : null);
  }

  async function write(name: string, record: LearningRecord, refreshCard: boolean) {
    await kv.set(learningKey(name), persistedLearningRecord.parse({ ...record, version: 1 }));
    if (refreshCard) bb.rpc.experimental_invalidate(["learning-card"]);
  }

  async function roleForThread(threadId: string) {
    const placement = await team.placementFor(threadId);
    return placement?.kind === "agent" ? await team.findRole(placement.agent) : null;
  }

  async function change<T>(
    findRole: () => ReturnType<TeamStore["findRole"]>,
    update: (record: LearningRecord, date: string) => T,
    refreshCard = false,
    shouldWrite: (result: T) => boolean = () => true,
  ) {
    return team.serialRoleChange(async () => {
      const role = await findRole();
      if (!role?.learning) throw new LearningError(role ? `Learning is turned off for ${role.name}.` : "This chat has no learning record.", "learning_disabled");
      const record = await get(role.name) ?? structuredClone(emptyRecord);
      const result = update(record, now());
      if (shouldWrite(result)) await write(role.name, record, refreshCard);
      return result;
    });
  }

  async function finishUnattempted(threadId: string) {
    const history = await bb.sdk.threads.promptHistory({ threadId, limit: "20" }).catch(() => []);
    for (const prompt of history) {
      const parts = prompt.input.filter((part) => part.visibility !== "agent-only");
      if (!parts.length) continue;
      const [part] = parts;
      // A typed, dictated, or attached answer needs the tutor to summarize it.
      if (parts.length !== 1 || part.type !== "text" || part.mentions.length) break;
      if (part.text.trim() === "Give me a problem") break;
      if (lessonActions.includes(part.text.trim())) continue;
      if (!part.text.startsWith(lessonStartPrefix)) break;
      const question = part.text.slice(lessonStartPrefix.length).split("\nFirst move: ")[0];
      const source = `${threadId}:${prompt.id}`;
      const result = await change(() => roleForThread(threadId), (record, date) => {
        if (record.next?.question !== question) return { saved: false, changed: false };
        if (record.sessions.some((session) => session.source === source)) return { saved: true, changed: false };
        const topic = record.route.find((step) => step.status === "current")?.title ?? "Saved exercise";
        record.sessions = [...record.sessions, { date, topic, attempt: false, slips: [], source }].slice(-100);
        return { saved: true, changed: true };
      }, true, ({ changed }) => changed);
      return { saved: result.saved };
    }
    return { saved: false };
  }

  return {
    finishUnattempted,
    async resolveBot(name: string | undefined, threadId: string | undefined) {
      if (name) return name;
      const role = threadId ? await roleForThread(threadId) : null;
      if (!role) throw new LearningError("Pass a bot name when running outside its chat.", "learning_bot_required");
      return role.name;
    },
    async show(name: string) {
      const role = await team.requireRole(name);
      return { role: role.name, enabled: role.learning === true, record: await get(role.name) };
    },
    summary(record: LearningRecord | null) {
      return {
        next: record?.next ?? null,
        currentStep: record?.route.flatMap((step, index) => step.status === "current" ? [{ step: index + 1, title: step.title }] : [])[0] ?? null,
        recentSlips: record?.slips.slice(-3).reverse().map((entry) => ({ ...entry, id: entry.id ?? slipFor(entry.text).id })) ?? [],
        daysSinceLastVisit: daysSinceLastVisit(record),
      };
    },
    async getForRole(name: string) {
      const role = await team.requireRole(name);
      return cardForRole(role.name, role.learning === true);
    },
    async getForThread(threadId: string) {
      const role = await roleForThread(threadId);
      return role ? cardForRole(role.name, role.learning === true) : card(false, null);
    },
    next(name: string, question: string, firstMove: string) {
      return change(() => team.requireRole(name), (record, date) => {
        record.next = nextValue(question, firstMove, date);
        return record.next;
      }, true);
    },
    route(name: string, step: number, complete: boolean) {
      return change(() => team.requireRole(name), (record) => setStep(record, step, complete));
    },
    log(name: string, input: LogInput) {
      if (input.noAttempt && (input.right !== undefined || input.slips?.length)) {
        throw new LearningError("A no-attempt session has no success or slip to record.", "no_attempt_with_evidence");
      }
      if (input.next !== undefined && input.firstMove === undefined) {
        throw new LearningError("Pass --first-move with a new question.", "first_move_required");
      }
      if (input.complete && input.step === undefined) {
        throw new LearningError("Pass --step to select the next step when completing this one.", "learning_step_required");
      }
      return change(() => team.requireRole(name), (record, date) => {
        const previousSession = input.source ? record.sessions.find((session) => session.source === input.source) : undefined;
        if (previousSession) {
          return { session: previousSession, next: record.next, duplicate: true };
        }
        const observed = (input.slips ?? []).map((text) => slipFor(learningNote.parse(text.trim())));
        const slips = [...new Map(observed.map((slip) => [slip.id, slip])).values()].map((slip) => {
          const previous = record.slips.find((entry) => (entry.id ?? slipFor(entry.text).id) === slip.id);
          return { ...slip, text: previous?.text ?? slip.text };
        });
        const session = {
          date, topic: learningNote.parse(input.topic.trim()), attempt: !input.noAttempt,
          ...(input.right === undefined ? {} : { right: learningNote.parse(input.right.trim()) }),
          ...(input.source ? { source: input.source } : {}),
          slips: slips.map((slip) => slip.text),
        };
        for (const slip of slips) {
          const at = record.slips.findIndex((entry) => (entry.id ?? slipFor(entry.text).id) === slip.id);
          const previous = at === -1 ? undefined : record.slips.splice(at, 1)[0];
          record.slips.push({ ...slip, count: (previous?.count ?? 0) + 1, lastSeen: date });
        }
        record.slips = record.slips.slice(-100);
        if (input.next !== undefined && input.firstMove !== undefined) {
          record.next = nextValue(input.next, input.firstMove, date);
        } else if (input.firstMove !== undefined && record.next) {
          record.next = { ...record.next, firstMove: learningNote.parse(input.firstMove.trim()), setAt: date };
        }
        if (input.step !== undefined) setStep(record, input.step, input.complete === true);
        record.sessions = [...record.sessions, session].slice(-100);
        return { session, next: record.next, duplicate: false };
      }, true, ({ duplicate }) => !duplicate);
    },
    concept(name: string, id: string, level: z.infer<typeof conceptLevel>, evidence: string) {
      return change(() => team.requireRole(name), (record, updatedAt) => {
        const key = conceptId.parse(id);
        const previous = record.concepts.find((entry) => entry.id === key);
        const entry = { id: key, title: previous?.title ?? key.replaceAll("-", " "), level, evidence: learningNote.parse(evidence.trim()), updatedAt };
        record.concepts = previous
          ? record.concepts.map((concept) => concept.id === key ? entry : concept)
          : [...record.concepts, entry];
        return entry;
      });
    },
    park(name: string, question: string) {
      return change(() => team.requireRole(name), (record, date) => park(record, question, date));
    },
    parkForThread(threadId: string, question: string) {
      return change(() => roleForThread(threadId), (record, date) => park(record, question, date));
    },
    import(name: string, raw: unknown) {
      return team.serialRoleChange(async () => {
        const role = await team.requireRole(name);
        const record = persistedLearningRecord.parse({ ...persistedLearningRecord.parse(raw), version: 1 });
        const existing = await get(role.name);
        if (existing) {
          if (JSON.stringify(persistedLearningRecord.parse({ ...existing, version: 1 })) === JSON.stringify(record)) return existing;
          throw new LearningError(`${role.name} already has a learning record.`, "learning_exists");
        }
        await write(role.name, record, true);
        return record;
      });
    },
  };
}

export type LearningStore = ReturnType<typeof createLearningStore>;
