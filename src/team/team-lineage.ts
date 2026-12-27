/**
 * Where a thread sits in Simple mode. One pure resolver used by the sidebar,
 * `bb team`, the agent page and role history, so every surface agrees.
 * The rules are in EDGE-CASES.md (section A):
 *
 *  - A role given to the thread itself always wins ("manual").
 *  - Otherwise the thread inherits the role of its nearest ancestor that has
 *    one ("inherited"): children, grandchildren and forks of a Builder thread
 *    sit under Builder with no "Add to team as…". Parent-thread markers don't
 *    stop the walk; only the current Chief does.
 *  - The Chief's unassigned descendants are the Chief's helpers.
 *  - "Not on team" on a thread stops inheritance for it and its subtree.
 *  - The walk follows the live parent, else the parent the server remembered
 *    (bb cuts a thread loose when its parent is archived), through archived
 *    ancestors too. A thread with no lineage goes to Other threads.
 */

export interface LineageThread {
  id: string;
  parentThreadId: string | null;
}

export type Placement =
  | { kind: "chief" }
  | { kind: "agent"; agent: string; source: "manual" | "inherited" }
  | { kind: "chief-helper" }
  | { kind: "other" };

export interface Lineage {
  /** Remembered parent by thread id, kept when bb releases a child on archive. */
  edges: Readonly<Record<string, string>>;
  /** Threads marked "Not on team". */
  optedOut: readonly string[];
  /** The role an archived thread had when it was archived. */
  frozen: Readonly<Record<string, string>>;
}

export const EMPTY_LINEAGE: Lineage = { edges: {}, optedOut: [], frozen: {} };

const MAX_DEPTH = 64;
const OTHER: Placement = { kind: "other" };

export interface PlacementInput {
  threads: readonly LineageThread[];
  /** Stored team names by thread id, archived threads included. */
  teamNames: Readonly<Record<string, string>>;
  /** Maps a stored team name to its role, or null when it names no role. */
  roleFor: (teamName: string) => string | null;
  chiefThreadId: string | null;
  edges?: Readonly<Record<string, string>>;
  optedOut?: ReadonlySet<string>;
  /**
   * Chiefs replaced by a Chief model switch. Each one shows in Other (or the
   * Chief's history) itself, but its unassigned helpers stay the Chief's
   * helpers, so switching the Chief's model never scatters its team (B2).
   */
  earlierChiefIds?: ReadonlySet<string>;
  chiefChatIds?: ReadonlySet<string>;
}

/** Internal only: an earlier chief places itself in Other but passes the Chief's lineage down. */
type Step = Placement | { kind: "former-chief" };

function inheritFrom(parent: Step): Placement {
  if (parent.kind === "chief" || parent.kind === "chief-helper" || parent.kind === "former-chief") return { kind: "chief-helper" };
  if (parent.kind === "agent") return { kind: "agent", agent: parent.agent, source: "inherited" };
  return OTHER;
}

export function resolvePlacements(input: PlacementInput): Map<string, Placement> {
  const { teamNames, roleFor, chiefThreadId, edges = {}, optedOut = new Set(), earlierChiefIds = new Set(), chiefChatIds = new Set() } = input;
  const byId = new Map(input.threads.map((thread) => [thread.id, thread]));
  const resolved = new Map<string, Step>();

  function own(id: string): Step | null {
    if (id === chiefThreadId || chiefChatIds.has(id)) return { kind: "chief" };
    const stored = teamNames[id];
    if (stored?.toLocaleLowerCase() === "chief") return { kind: "chief" };
    const agent = stored ? roleFor(stored) : null;
    if (agent) return { kind: "agent", agent, source: "manual" };
    if (optedOut.has(id)) return OTHER;
    if (earlierChiefIds.has(id)) return { kind: "former-chief" };
    return null;
  }
  const parentOf = (id: string): string | null => byId.get(id)?.parentThreadId ?? edges[id] ?? null;

  function resolve(id: string): void {
    // Walk up until something decides, then fill in the chain on the way back.
    const chain: string[] = [];
    const seen = new Set<string>();
    let decided: Step = OTHER;
    let current: string | null = id;
    while (current !== null) {
      const hit = resolved.get(current);
      if (hit) { decided = hit; break; }
      if (seen.has(current) || chain.length >= MAX_DEPTH) break; // a loop or absurd depth: Other
      seen.add(current);
      const self = own(current);
      if (self) { resolved.set(current, self); decided = self; break; }
      chain.push(current);
      current = parentOf(current);
    }
    for (let index = chain.length - 1; index >= 0; index -= 1) {
      decided = inheritFrom(decided);
      resolved.set(chain[index], decided);
    }
  }

  for (const thread of input.threads) resolve(thread.id);
  const placements = new Map<string, Placement>();
  for (const [id, step] of resolved) placements.set(id, step.kind === "former-chief" ? OTHER : step);
  return placements;
}

/** The role a placement gives, for history and counts. */
export function roleOf(placement: Placement | undefined): string | null {
  return placement?.kind === "agent" ? placement.agent : null;
}
