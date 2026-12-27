/** What the composer's own provider/model picker has selected, reduced to what a switch needs. */
export interface ModelPick {
  providerId: string;
  model: string;
  reasoningLevel?: string;
}

export type PickChange =
  | { kind: "none" }
  /** Same harness: change this chat's model in place (guarded). */
  | { kind: "same-provider"; pick: ModelPick; reasoningChanged: boolean }
  /** Another harness: only a linked new chat can continue it. */
  | { kind: "cross-provider"; pick: ModelPick };

export function toPick(selection: { providerId?: string; model?: string; reasoningLevel?: string } | null | undefined): ModelPick | null {
  if (!selection?.providerId || !selection.model) return null;
  return { providerId: selection.providerId, model: selection.model, ...(selection.reasoningLevel ? { reasoningLevel: selection.reasoningLevel } : {}) };
}

export function pickKey(pick: ModelPick | null): string {
  return pick ? `${pick.providerId}\u0000${pick.model}\u0000${pick.reasoningLevel ?? ""}` : "";
}

/** How a new picker value differs from the chat's current execution. Service tier is left to the host. */
export function classifyPick(from: ModelPick, to: ModelPick): PickChange {
  if (to.providerId !== from.providerId) return { kind: "cross-provider", pick: to };
  const reasoningChanged = (to.reasoningLevel ?? "") !== (from.reasoningLevel ?? "");
  if (to.model === from.model && !reasoningChanged) return { kind: "none" };
  return { kind: "same-provider", pick: to, reasoningChanged };
}

interface DraftLike {
  text: string;
  mentions: readonly unknown[];
  attachments: readonly unknown[];
}

export function isEmptyDraft(draft: DraftLike | null | undefined): boolean {
  return !draft || (!draft.text.trim() && draft.mentions.length === 0 && draft.attachments.length === 0);
}

/** Same text, same mention pills and same attachments: nothing about the draft changed. */
export function sameDraft(a: DraftLike | null | undefined, b: DraftLike | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.text === b.text && JSON.stringify(a.mentions) === JSON.stringify(b.mentions) && JSON.stringify(a.attachments) === JSON.stringify(b.attachments);
}

/** Errors that mean the chat already runs on the picked model, so there is nothing to undo. */
export function isAlreadyOnModel(message: string): boolean {
  return /already (using that model|on )/i.test(message);
}

/** Drafts carried to the linked chat a cross-harness switch opens, keyed by that chat. */
export interface DraftCarry<D> {
  draft: D;
  /** Clears the chat it came from, only while it still holds exactly this draft. */
  clearSource(): void;
}

export function createCarryStore<D>() {
  const carries = new Map<string, DraftCarry<D>>();
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    peek(threadId: string) { return carries.get(threadId); },
    put(threadId: string, carry: DraftCarry<D>) {
      carries.set(threadId, carry);
      listeners.forEach(listener => listener());
    },
    take(threadId: string): DraftCarry<D> | null {
      const carry = carries.get(threadId) ?? null;
      carries.delete(threadId);
      return carry;
    },
  };
}
