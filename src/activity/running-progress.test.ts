import { describe, expect, it, vi } from "vitest";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  formatElapsed,
  progressLabel,
  progressPercent,
  resolveCurrentProjectId,
  selectRunningAgents,
  selectRunningWork,
  type RunningProgressItem,
} from "./running-progress-contract";
import { registerRunningProgress } from "./running-progress";
import { EMPTY_LINEAGE, type Placement } from "../team/team-lineage";
import type { RoleRecord } from "../team/team";
import { STALE_AFTER_MS } from "../chat/thread-groups";

const NOW = 1_700_000_000_000;

function makeThread(overrides: Partial<PluginSidebarThread> & { id: string }): PluginSidebarThread {
  return {
    projectId: "proj_a",
    title: overrides.id,
    titleFallback: null,
    displayTitle: overrides.title ?? overrides.id,
    parentThreadId: null,
    lifecycleOwnerThreadId: null,
    parentNotifications: "auto",
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    status: "active",
    runtimeStatus: "active",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 },
    indicator: "runtime",
    indicatorLabel: "Running",
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    href: `/projects/${overrides.projectId ?? "proj_a"}/threads/${overrides.id}`,
    isHidden: false,
    environment: null,
    experimental_workEnvironmentIds: [],
    host: null,
    createdAt: NOW - 86_400_000,
    updatedAt: NOW - 2_000,
    lastReadAt: null,
    latestAttentionAt: NOW - 2_000,
    experimental_statusChangedAt: NOW - 2_000,
    ...overrides,
  };
}

const ROLES: RoleRecord[] = [
  { name: "Reviewer", description: "Reviews", eyes: null, color: "blue", createdAt: 4 },
  { name: "Builder", description: "Builds", eyes: null, color: "blue", createdAt: 1 },
  { name: "Researcher", description: "Researches", eyes: null, color: "violet", createdAt: 2 },
  { name: "SecretBot", description: "Private", eyes: null, color: "slate", titanPrivate: true, createdAt: 3 },
];

describe("formatElapsed and progress helpers", () => {
  it("formats elapsed time cleanly and returns em-dash when unavailable", () => {
    expect(formatElapsed(null, NOW)).toBe("—");
    expect(formatElapsed(Number.NaN, NOW)).toBe("—");
    expect(formatElapsed(NOW + 5_000, NOW)).toBe("0s");
    expect(formatElapsed(NOW - 42_000, NOW)).toBe("42s");
    expect(formatElapsed(NOW - 125_000, NOW)).toBe("2m 05s");
    expect(formatElapsed(NOW - 3_720_000, NOW)).toBe("1h 02m");
  });

  it("computes determinate percentage/label and never fakes indeterminate progress", () => {
    expect(progressPercent({ kind: "indeterminate" })).toBeNull();
    expect(progressLabel({ kind: "indeterminate" })).toBeNull();
    expect(progressPercent({ kind: "determinate", completed: 3, total: 5 })).toBe(60);
    expect(progressLabel({ kind: "determinate", completed: 3, total: 5 })).toBe("3/5");
    expect(progressPercent({ kind: "determinate", completed: 7, total: 5 })).toBe(100);
    expect(progressLabel({ kind: "determinate", completed: 7, total: 5 })).toBe("5/5");
  });
});

describe("selectRunningAgents", () => {
  it("hides reassigned public descendants of private or opted-out ancestors", () => {
    const parent = makeThread({ id: "thr_parent", parentThreadId: "thr_chief" });
    const child = makeThread({ id: "thr_child", parentThreadId: "thr_parent" });
    const select = (parentRole: string, optedOut: string[] = []) => selectRunningAgents({
      threads: [parent, child], roles: ROLES, teamNames: { thr_parent: parentRole, thr_child: "Builder" },
      lineage: { ...EMPTY_LINEAGE, optedOut }, chiefThreadId: "thr_chief", currentProjectId: "proj_a", now: NOW, displayName: n => n,
      serverProgress: new Map([parent, child].map(t => [t.id, { threadId: t.id, runStartedAt: NOW, progress: { kind: "indeterminate" as const } }])),
    });
    expect(select("Chief").map(row => row.threadId)).toContain("thr_child");
    expect(select("SecretBot")).toEqual([]);
    expect(select("Builder", ["thr_parent"])).toEqual([]);
    expect(select("missing")).toEqual([]);
    expect(select("Builder").map(row => row.threadId)).toEqual(["thr_child", "thr_parent"]);
  });

  it("covers all authorized running agents in current project including nested descendants and concurrent jobs from one bot", () => {
    const threads = [
      makeThread({ id: "thr_chief", title: "Chief", status: "idle", runtimeStatus: "idle" }),
      makeThread({ id: "thr_b1", title: "Fix glass rim", parentThreadId: "thr_chief" }),
      makeThread({ id: "thr_b2", title: "Write widget", parentThreadId: "thr_chief" }),
      makeThread({ id: "thr_b3_child", title: "Subtask", parentThreadId: "thr_b1" }),
      makeThread({ id: "thr_res", title: "Scan docs", parentThreadId: null }),
      makeThread({ id: "thr_helper", title: "Quick check", parentThreadId: "thr_chief" }),
    ];
    const progress = new Map<string, RunningProgressItem>([
      ["thr_b1", { threadId: "thr_b1", runStartedAt: NOW - 120_000, progress: { kind: "determinate", completed: 2, total: 4 } }],
      ["thr_b2", { threadId: "thr_b2", runStartedAt: NOW - 30_000, progress: { kind: "indeterminate" } }],
      ["thr_b3_child", { threadId: "thr_b3_child", runStartedAt: null, progress: { kind: "indeterminate" } }],
      ["thr_res", { threadId: "thr_res", runStartedAt: NOW - 60_000, progress: { kind: "determinate", completed: 1, total: 3 } }],
      ["thr_helper", { threadId: "thr_helper", runStartedAt: null, progress: { kind: "indeterminate" } }],
    ]);

    const rows = selectRunningAgents({
      threads,
      roles: ROLES,
      teamNames: { thr_b1: "Builder", thr_b2: "Builder", thr_res: "Researcher" },
      lineage: EMPTY_LINEAGE,
      chiefThreadId: "thr_chief",
      currentProjectId: "proj_a",
      serverProgress: progress,
      displayName: (name) => name === "Builder" ? "Bob" : name,
      now: NOW,
    });

    // Sorted by earliest runStartedAt first, then unknown runStartedAt
    expect(rows.map((r) => r.threadId)).toEqual(["thr_b1", "thr_res", "thr_b2", "thr_b3_child", "thr_helper"]);
    // Multiple concurrent Builder jobs (b1, b2, b3_child) each get minimal distinguishing labels
    expect(rows[0]).toMatchObject({ label: "Bob", detail: "Fix glass rim", runStartedAt: NOW - 120_000 });
    expect(rows[2]).toMatchObject({ label: "Bob", detail: "Write widget" });
    expect(rows[3]).toMatchObject({ label: "Bob", detail: "Subtask", runStartedAt: null });
    // Single Researcher job has no redundant detail
    expect(rows[1]).toMatchObject({ label: "Researcher", detail: null });
    // Unassigned Chief helper gets distinguishing label
    expect(rows[4]).toMatchObject({ label: "Chief", detail: "Quick check", isChief: true });
  });

  it("adds #1/#2 disambiguators when two jobs from one bot share the same title", () => {
    const threads = [
      makeThread({ id: "thr_1", title: "Audit", updatedAt: NOW - 1_000 }),
      makeThread({ id: "thr_2", title: "Audit", updatedAt: NOW - 2_000 }),
    ];
    const rows = selectRunningAgents({
      threads,
      roles: ROLES,
      teamNames: { thr_1: "Builder", thr_2: "Builder" },
      lineage: EMPTY_LINEAGE,
      chiefThreadId: null,
      currentProjectId: "proj_a",
      serverProgress: new Map([
        ["thr_1", { threadId: "thr_1", runStartedAt: null, progress: { kind: "indeterminate" } }],
        ["thr_2", { threadId: "thr_2", runStartedAt: null, progress: { kind: "indeterminate" } }],
      ]),
      displayName: (n) => n,
      now: NOW,
    });
    expect(rows.map((r) => r.detail)).toEqual(["Audit #1", "Audit #2"]);
  });

  it("excludes roles whose titanPrivate flag is unset when omitted by the server snapshot (legacy titanPrivateRole setting)", () => {
    const legacyPrivateRole: RoleRecord = { name: "Vault", description: "Legacy private", eyes: null, color: "slate", createdAt: 4 };
    const threads = [
      makeThread({ id: "thr_ok", title: "Public work" }),
      makeThread({ id: "thr_legacy_1", title: "Secret A" }),
      makeThread({ id: "thr_legacy_2", title: "Secret B" }),
    ];
    // Server snapshot excludes Vault because legacy titanPrivateRole names "Vault".
    const rows = selectRunningAgents({
      threads,
      roles: [...ROLES, legacyPrivateRole],
      teamNames: { thr_ok: "Builder", thr_legacy_1: "Vault", thr_legacy_2: "Vault" },
      lineage: EMPTY_LINEAGE,
      chiefThreadId: null,
      currentProjectId: "proj_a",
      serverProgress: new Map([
        ["thr_ok", { threadId: "thr_ok", runStartedAt: NOW - 10_000, progress: { kind: "indeterminate" } }],
      ]),
      displayName: (n) => n,
      now: NOW,
    });
    expect(rows.map((r) => r.threadId)).toEqual(["thr_ok"]);
  });

  it("excludes idle, private, opted-out, parentNotifications=off children, unknown ownership, stale, archived, hidden, and other-project threads", () => {
    const threads = [
      makeThread({ id: "thr_ok", title: "Valid run" }),
      makeThread({ id: "thr_idle", status: "idle", runtimeStatus: "idle" }),
      makeThread({ id: "thr_pending", hasPendingInteraction: true }),
      makeThread({ id: "thr_offline", runtimeStatus: "waiting-for-host" }),
      makeThread({ id: "thr_archived", isArchived: true }),
      makeThread({ id: "thr_hidden", isHidden: true }),
      makeThread({ id: "thr_stale", updatedAt: NOW - STALE_AFTER_MS - 1 }),
      makeThread({ id: "thr_other_proj", projectId: "proj_b" }),
      makeThread({ id: "thr_private", title: "Secret work" }),
      makeThread({ id: "thr_private_child", parentThreadId: "thr_private" }),
      makeThread({ id: "thr_opted_out", parentThreadId: "thr_ok" }),
      makeThread({ id: "thr_opted_out_child", parentThreadId: "thr_opted_out" }),
      makeThread({ id: "thr_notif_off", parentThreadId: "thr_ok", parentNotifications: "off" }),
      makeThread({ id: "thr_unknown", title: "Random unowned" }),
    ];

    const rows = selectRunningAgents({
      threads,
      roles: ROLES,
      teamNames: {
        thr_ok: "Builder",
        thr_idle: "Builder",
        thr_pending: "Builder",
        thr_offline: "Builder",
        thr_archived: "Builder",
        thr_hidden: "Builder",
        thr_stale: "Builder",
        thr_other_proj: "Builder",
        thr_private: "SecretBot",
      },
      lineage: { edges: {}, optedOut: ["thr_opted_out"], frozen: {} },
      chiefThreadId: null,
      currentProjectId: "proj_a",
      serverProgress: new Map(
        threads.map((t) => [t.id, { threadId: t.id, runStartedAt: NOW - 5_000, progress: { kind: "indeterminate" as const } }]),
      ),
      displayName: (n) => n,
      now: NOW,
    });

    expect(rows.map((r) => r.threadId)).toEqual(["thr_ok"]);
  });

  it("fails closed when currentProjectId is null", () => {
    const threads = [makeThread({ id: "thr_ok" })];
    const rows = selectRunningAgents({
      threads,
      roles: ROLES,
      teamNames: { thr_ok: "Builder" },
      lineage: EMPTY_LINEAGE,
      chiefThreadId: null,
      currentProjectId: null,
      serverProgress: new Map(),
      displayName: (n) => n,
      now: NOW,
    });
    expect(rows).toEqual([]);
  });

  it("resolves active project from URL, scope, or Chief thread, and fails closed when URL and sidebar scope disagree", () => {
    const chief = makeThread({ id: "thr_chief", projectId: "proj_personal" });
    expect(resolveCurrentProjectId({ projectId: "proj_x", threadId: null }, [chief], "thr_chief", "/")).toBe("proj_x");
    expect(resolveCurrentProjectId({ projectId: null, threadId: null }, [chief], "thr_chief", "/projects/proj_url/threads/t1")).toBe("proj_url");
    expect(resolveCurrentProjectId({ projectId: "proj_url", threadId: null }, [chief], "thr_chief", "/projects/proj_url/threads/t1")).toBe("proj_url");
    // Disagreement during project transition -> fail closed (null)!
    expect(resolveCurrentProjectId({ projectId: "proj_old", threadId: null }, [chief], "thr_chief", "/projects/proj_new/threads/t1")).toBeNull();
    expect(resolveCurrentProjectId({ projectId: null, threadId: "thr_chief" }, [chief], "thr_chief", "/projects/proj_new/threads/t1")).toBeNull();
    expect(resolveCurrentProjectId({ projectId: null, threadId: null }, [chief], "thr_chief", "/plugins/running-threads-plus/chief")).toBe("proj_personal");
    expect(resolveCurrentProjectId({ projectId: null, threadId: null }, [], null, "/")).toBeNull();
  });
});

describe("registerRunningProgress (server)", () => {
  function createHarness(opts: {
    review?: () => Promise<{stage: string; reviewer: string}>;
    legacyPrivateRole?: string;
    extraPlacements?: Record<string, Placement>;
    teamNames?: Record<string, string>;
    edges?: Record<string, string>;
    chiefThreadId?: string | null;
    onEventsList?: (args: { threadId: string; types?: readonly string[]; afterSeq?: string; beforeSeq?: string; limit?: string }) => Promise<void> | void;
  } = {}) {
    let clock = NOW;
    const kvData = new Map<string, unknown>();
    const handlers = new Map<string, Array<(payload: any) => void>>();
    const invalidations: string[][] = [];
    let registeredSnapshot: ((input: { projectId: string }, ctx?: any) => Promise<any>) | null = null;
    const threadList: any[] = [];
    const eventsByThread = new Map<string, any[]>();
    const eventQueries: Array<{ threadId: string; afterSeq?: string }> = [];
    const defaultCtx = {
      experimental_caller: { kind: "client" as const },
      experimental_user: { id: "user_owner" },
      experimental_signal: new AbortController().signal,
    };

    const bb = {
      log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
      storage: {
        kv: {
          get: async (k: string) => kvData.get(k),
          set: async (k: string, v: unknown) => { kvData.set(k, v); },
          delete: async (k: string) => { kvData.delete(k); },
          list: async (prefix: string) => [...kvData.keys()].filter((k) => k.startsWith(prefix)),
        },
      },
      events: {
        on: (name: string, fn: (payload: any) => void) => {
          const list = handlers.get(name) ?? [];
          list.push(fn);
          handlers.set(name, list);
        },
      },
      rpc: {
        experimental_invalidate: (tags: string[]) => { invalidations.push(tags); },
        register: (_contract: unknown, impl: { snapshot: (input: { projectId: string }, ctx?: any) => Promise<any> }) => {
          registeredSnapshot = impl.snapshot;
        },
      },
      sdk: {
        projects: {
          list: async () => [{ id: "proj_a" }, { id: "proj_b" }],
          get: async ({ projectId }: { projectId: string }) => {
            if (projectId === "proj_missing") throw new Error("Not found");
            return { id: projectId };
          },
        },
        threads: {
          list: async (query?: { projectId?: string; limit?: number; offset?: number }) => {
            const filtered = query?.projectId
              ? threadList.filter((t) => (t.projectId ?? "proj_a") === query.projectId)
              : threadList;
            const offset = query?.offset ?? 0;
            const limit = query?.limit ?? 200;
            return filtered.slice(offset, offset + limit).map((t) => ({ projectId: "proj_a", ...t }));
          },
          events: {
            list: async (args: { threadId: string; types?: readonly string[]; afterSeq?: string; beforeSeq?: string; limit?: string }) => {
              const { threadId, types, afterSeq, beforeSeq, limit } = args;
              eventQueries.push({ threadId, afterSeq });
              await opts.onEventsList?.(args);
              const minSeq = afterSeq ? Number(afterSeq) : 0;
              const maxSeq = beforeSeq ? Number(beforeSeq) : Number.POSITIVE_INFINITY;
              const sorted = (eventsByThread.get(threadId) ?? [])
                .filter((ev) => ev.seq > minSeq && ev.seq < maxSeq && (!types || types.includes(ev.type)))
                .sort((a, b) => b.seq - a.seq);
              const cap = limit ? Number(limit) : undefined;
              return cap && Number.isFinite(cap) ? sorted.slice(0, cap) : sorted;
            },
          },
        },
      },
    } as unknown as BbPluginApi;

    const placements = new Map<string, Placement>([
      ["thr_a", { kind: "agent", agent: "Builder", source: "manual" }],
      ["thr_b_other_proj", { kind: "agent", agent: "Builder", source: "manual" }],
      ["thr_page21", { kind: "agent", agent: "Builder", source: "manual" }],
      ["thr_priv", { kind: "agent", agent: "SecretBot", source: "manual" }],
      ["thr_other", { kind: "other" }],
      ...Object.entries(opts.extraPlacements ?? {}),
    ]);

    const snapshotTeam = vi.fn(async () => ({ placements, roles: ROLES, optedOut: ["thr_optout"],
      teamNames: opts.teamNames ?? {}, edges: opts.edges ?? {}, chiefId: opts.chiefThreadId ?? null }));
    registerRunningProgress(bb, {
      snapshotTeam,
      review: opts.review,
      isPublicChat: async id => id !== "paused",
      isPrivateRole: async (role) => role.titanPrivate === true || role.name === opts.legacyPrivateRole,
      now: () => clock,
    });

    return {
      kvData,
      snapshotTeam,
      invalidations,
      threadList,
      eventsByThread,
      eventQueries,
      defaultCtx,
      setClock: (v: number) => { clock = v; },
      emit: (name: string, payload: any) => {
        for (const fn of handlers.get(name) ?? []) fn(payload);
      },
      snapshot: (projectId = "proj_a", ctx: any = defaultCtx) => registeredSnapshot!({ projectId }, ctx),
    };
  }

  it("skips the team and event histories for an idle project", async () => {
    const h = createHarness();
    h.threadList.push({ id: "thr_a", projectId: "proj_a", updatedAt: NOW, parentThreadId: null, runtime: { displayStatus: "idle" } });
    expect((await h.snapshot()).items).toEqual([]);
    expect(h.snapshotTeam).not.toHaveBeenCalled();
    expect(h.eventQueries).toEqual([]);
  });

  it("reads subsequent event signals after the last processed sequence", async () => {
    const h = createHarness();
    const row = { id: "thr_a", projectId: "proj_a", updatedAt: NOW, parentThreadId: null, runtime: { displayStatus: "active" } };
    h.threadList.push(row);
    h.eventsByThread.set("thr_a", [{ seq: 1, type: "turn/started", createdAt: NOW - 1000, data: {} }]);
    await h.snapshot();
    h.eventQueries.length = 0;
    h.eventsByThread.get("thr_a")!.push({ seq: 2, type: "turn/plan/updated", createdAt: NOW, data: { plan: [{ status: "completed" }] } });
    h.emit("experimental_thread.events", { thread: row, sequence: 2 });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(h.eventQueries.length).toBeGreaterThan(0);
    expect(h.eventQueries.every(query => query.afterSeq === "1")).toBe(true);
    expect((await h.snapshot()).items[0].progress).toMatchObject({ kind: "determinate", completed: 1, total: 1 });
  });

  it("keeps progress through hiding and unhiding a running job without exposing its hidden idle parent", async () => {
    const h = createHarness({ extraPlacements: { owner: { kind: "agent", agent: "Builder", source: "manual" } } });
    const job = { id: "thr_a", parentThreadId: "owner", parentNotifications: "auto", visibility: "visible",
      updatedAt: NOW, runtime: { displayStatus: "active" } };
    h.threadList.push({ id: "owner", parentThreadId: null, visibility: "hidden", runtime: { displayStatus: "idle" } }, job);
    h.eventsByThread.set(job.id, [
      { seq: 1, type: "turn/started", createdAt: NOW - 1000, data: {} },
      { seq: 2, type: "turn/plan/updated", createdAt: NOW, data: { plan: [{ status: "completed" }, { status: "active" }] } },
    ]);
    const initial = await h.snapshot();
    expect(initial.items).toMatchObject([{ threadId: job.id, progress: { kind: "determinate", completed: 1, total: 2 } }]);
    const stored = h.kvData.get("run-progress:thr_a");
    expect(stored).toMatchObject({ completed: 1, total: 2 });

    job.visibility = "hidden";
    const hidden = await h.snapshot();
    expect(hidden.idleParentIds).toEqual([]);
    expect.soft(hidden.items).toEqual(initial.items);
    expect(h.kvData.get("run-progress:thr_a")).toEqual(stored);

    job.visibility = "visible";
    expect((await h.snapshot()).items).toEqual(initial.items);
  });

  it("shows only the assigned public Reviewer under the idle writer and Chief", async () => {
    let reviewer = "review";
    const h = createHarness({ chiefThreadId: "chief", review: async () => ({ stage: "assigned", reviewer }),
      extraPlacements: { chief: { kind: "chief" }, review: { kind: "agent", agent: "Reviewer", source: "manual" },
        paused: { kind: "agent", agent: "Reviewer", source: "manual" } } });
    const threads = [makeThread({ id: "chief", status: "idle", runtimeStatus: "idle" }),
      makeThread({ id: "thr_a", parentThreadId: "chief", status: "idle", runtimeStatus: "idle" }),
      ...["review", "paused"].map(id => makeThread({ id, parentThreadId: "thr_a", parentNotifications: "off" }))];
    h.threadList.push(...threads.map(t => ({...t, runtime: {displayStatus: t.status}})));
    const snap = await h.snapshot();
    expect(snap.items.map((i: RunningProgressItem) => i.threadId)).toEqual(["review"]);
    expect(snap.idleParentIds).toEqual(["thr_a", "chief"]);
    const work = (bot: string) => selectRunningWork({ threads, idleParentIds: snap.idleParentIds, roles: ROLES, teamNames: { thr_a: "Builder", review: bot },
      lineage: EMPTY_LINEAGE, chiefThreadId: "chief", currentProjectId: "proj_a", now: NOW, displayName: n => n,
      serverProgress: new Map([["review", snap.items[0]]]) });
    expect(work("Reviewer").rows).toMatchObject([{ agentKey: "Reviewer" }]);
    expect(work("Reviewer").idleParents.get("thr_a")?.jobTitle).toBe("Waiting for review · thr_a");
    expect(work("Builder").rows).toEqual([]);
    reviewer = "paused";
    expect((await h.snapshot()).items).toEqual([]);
  });

  it("labels a running writer fixing findings without changing its bot", async () => {
    const h = createHarness({ review: async () => ({ stage: "findings", reviewer: "old" }) });
    const thread = makeThread({ id: "thr_a", title: "Clock" });
    h.threadList.push({ ...thread, runtime: { displayStatus: "active" } });
    const snap = await h.snapshot();
    expect(selectRunningAgents({ threads: [thread], roles: ROLES, teamNames: { thr_a: "Builder" },
      lineage: EMPTY_LINEAGE, chiefThreadId: "chief", currentProjectId: "proj_a", now: NOW, displayName: n => n,
      serverProgress: new Map([["thr_a", snap.items[0]]]) })).toMatchObject([
      { agentKey: "Builder", jobTitle: "Fixing review findings · Clock" },
    ]);
  });

  it("never shows jobs whose automatic notifications are off", async () => {
    const h = createHarness();
    for (const id of ["thr_a", "thr_priv", "thr_other"]) {
      h.threadList.push({ id, updatedAt: NOW, parentThreadId: "thr_chief", parentNotifications: "off", runtime: { displayStatus: "active" } });
    }
    expect((await h.snapshot()).items).toEqual([]);
  });

  it.each([undefined, "Researcher"])("authorizes only eligible idle ancestors with legacy private role %s", async legacyPrivateRole => {
    const h = createHarness({ legacyPrivateRole, chiefThreadId: "chief", extraPlacements: {
      owner: { kind: "agent", agent: "Researcher", source: "manual" }, chief: { kind: "chief" },
    } });
    const idle = { updatedAt: NOW - STALE_AFTER_MS, parentNotifications: "auto", runtime: { displayStatus: "idle" } };
    h.threadList.push(
      { ...idle, id: "chief", parentThreadId: null },
      { ...idle, id: "owner", parentThreadId: "chief" },
      { ...idle, id: "thr_b_other_proj", parentThreadId: null },
      { id: "thr_a", parentThreadId: "owner", updatedAt: NOW, parentNotifications: "auto", runtime: { displayStatus: "active" } },
    );
    const snap = await h.snapshot();
    expect(snap.idleParentIds).toEqual(legacyPrivateRole ? [] : ["owner", "chief"]);
    expect(h.eventQueries.every(q => q.threadId === "thr_a")).toBe(true);
    expect(h.kvData.has("run-progress:owner")).toBe(false);
  });

  it.each([
    { visibility: "hidden" }, { archivedAt: NOW }, { deletedAt: NOW },
    { projectId: "proj_b" }, { parentThreadId: "chief", parentNotifications: "off" },
  ])("withholds excluded parent IDs without removing an authorized job for %j", async fields => {
    const h = createHarness({ chiefThreadId: "chief", extraPlacements: {
      owner: { kind: "agent", agent: "Builder", source: "manual" }, chief: { kind: "chief" },
    } });
    h.threadList.push(
      { id: "chief", parentThreadId: null, runtime: { displayStatus: "idle" } },
      { id: "owner", parentThreadId: "chief", runtime: { displayStatus: "idle" }, ...fields },
      { id: "thr_a", parentThreadId: "owner", updatedAt: NOW, runtime: { displayStatus: "active" } },
    );
    const snap = await h.snapshot();
    expect(snap.items).toMatchObject([{ threadId: "thr_a" }]);
    expect(snap.idleParentIds).toEqual([]);
  });

  it("hides a running child reassigned to a public bot when an ancestor is private, opted out, or missing a role", async () => {
    const h = createHarness({
      chiefThreadId: "thr_chief",
      extraPlacements: {
        thr_child_under_priv: { kind: "agent", agent: "Builder", source: "manual" },
        thr_child_under_idle_priv: { kind: "agent", agent: "Builder", source: "manual" },
        thr_child_under_optout: { kind: "agent", agent: "Builder", source: "manual" },
        thr_child_under_missing: { kind: "agent", agent: "Builder", source: "manual" },
        thr_child_under_public: { kind: "agent", agent: "Builder", source: "manual" },
      },
      teamNames: {
        thr_priv: "SecretBot",
        thr_idle_priv: "SecretBot",
        thr_missing_parent: "DeletedRole",
        thr_a: "Builder",
        thr_child_under_priv: "Builder",
        thr_child_under_idle_priv: "Builder",
        thr_child_under_optout: "Builder",
        thr_child_under_missing: "Builder",
        thr_child_under_public: "Builder",
      },
    });
    h.threadList.push(
      { id: "thr_priv", updatedAt: NOW, parentThreadId: "thr_chief", parentNotifications: "auto", runtime: { displayStatus: "active" } },
      { id: "thr_idle_priv", updatedAt: NOW, parentThreadId: "thr_chief", parentNotifications: "auto", runtime: { displayStatus: "idle" } },
      { id: "thr_optout", updatedAt: NOW, parentThreadId: "thr_chief", parentNotifications: "auto", runtime: { displayStatus: "idle" } },
      { id: "thr_missing_parent", updatedAt: NOW, parentThreadId: "thr_chief", parentNotifications: "auto", runtime: { displayStatus: "idle" } },
      { id: "thr_a", updatedAt: NOW, parentThreadId: "thr_chief", parentNotifications: "auto", runtime: { displayStatus: "idle" } },
      { id: "thr_child_under_priv", updatedAt: NOW, parentThreadId: "thr_priv", parentNotifications: "auto", runtime: { displayStatus: "active" } },
      { id: "thr_child_under_idle_priv", updatedAt: NOW, parentThreadId: "thr_idle_priv", parentNotifications: "auto", runtime: { displayStatus: "active" } },
      { id: "thr_child_under_optout", updatedAt: NOW, parentThreadId: "thr_optout", parentNotifications: "auto", runtime: { displayStatus: "active" } },
      { id: "thr_child_under_missing", updatedAt: NOW, parentThreadId: "thr_missing_parent", parentNotifications: "auto", runtime: { displayStatus: "active" } },
      { id: "thr_child_under_public", updatedAt: NOW, parentThreadId: "thr_a", parentNotifications: "auto", runtime: { displayStatus: "active" } },
    );
    const snap = await h.snapshot();
    expect(snap.items.map((item: { threadId: string }) => item.threadId)).toEqual(["thr_child_under_public"]);
    // Server-side private-ancestor filtering runs strictly BEFORE hydration (events.list is never called for hidden children).
    const hydratedThreadIds = new Set(h.eventQueries.map((q) => q.threadId));
    expect(hydratedThreadIds.has("thr_child_under_public")).toBe(true);
    for (const hidden of ["thr_priv", "thr_child_under_priv", "thr_child_under_idle_priv", "thr_child_under_optout", "thr_child_under_missing"]) {
      expect(hydratedThreadIds.has(hidden)).toBe(false);
    }
  });

  it("tracks start, plan milestones, stop, and reload hydration without storing step text", async () => {
    const h = createHarness();
    h.threadList.push(
      { id: "thr_a", archivedAt: null, deletedAt: null, updatedAt: NOW - 1000, hasPendingInteraction: false, parentThreadId: null, parentNotifications: "auto", runtime: { displayStatus: "active" } },
      { id: "thr_priv", archivedAt: null, deletedAt: null, updatedAt: NOW - 1000, hasPendingInteraction: false, parentThreadId: null, parentNotifications: "auto", runtime: { displayStatus: "active" } },
      { id: "thr_other", archivedAt: null, deletedAt: null, updatedAt: NOW - 1000, hasPendingInteraction: false, parentThreadId: null, parentNotifications: "auto", runtime: { displayStatus: "active" } },
    );

    // 1. Thread becomes active -> records runStartedAt & invalidates
    h.emit("thread.active", { thread: { id: "thr_a" } });
    await new Promise((r) => setTimeout(r, 10));
    expect(h.invalidations).toContainEqual(["running-progress"]);

    // 2. Plan update arrives -> stores ONLY counts (never step text)
    h.eventsByThread.set("thr_a", [
      { seq: 5, type: "turn/started", createdAt: NOW - 5_000, data: {} },
      {
        seq: 8,
        type: "turn/plan/updated",
        createdAt: NOW - 1_000,
        data: {
          explanation: "Secret internal reasoning",
          plan: [
            { step: "Private step 1", status: "completed" },
            { step: "Private step 2", status: "completed" },
            { step: "Private step 3", status: "active" },
          ],
        },
      },
    ]);
    h.emit("experimental_thread.events", { thread: { id: "thr_a", runtime: { displayStatus: "active" } }, sequence: 8 });
    await new Promise((r) => setTimeout(r, 10));

    // Verify zero step/explanation text is stored in KV
    const storedJson = JSON.stringify(h.kvData.get("run-progress:thr_a"));
    expect(storedJson).not.toContain("Private step");
    expect(storedJson).not.toContain("Secret internal");

    // 3. Snapshot returns ONLY thr_a (excludes private & unknown) with determinate 2/3
    // and uses the real turn/started timestamp (NOW - 5_000) rather than late notification time NOW
    const snap = await h.snapshot();
    expect(snap.items).toEqual([
      {
        threadId: "thr_a",
        runStartedAt: NOW - 5_000,
        progress: { kind: "determinate", completed: 2, total: 3 },
      },
    ]);

    // 4. Thread stops -> clears KV & invalidates
    h.emit("thread.idle", { thread: { id: "thr_a" } });
    await new Promise((r) => setTimeout(r, 10));
    expect(h.kvData.has("run-progress:thr_a")).toBe(false);
  });

  it("hydrates accurate runStartedAt from turn/started on cold start / reload, or null when unavailable", async () => {
    const h = createHarness();
    h.threadList.push({
      id: "thr_a",
      archivedAt: null,
      deletedAt: null,
      createdAt: NOW - 99_999_999,
      updatedAt: NOW - 1000,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "active" },
    });

    // Case A: no turn/started event -> runStartedAt is null (never createdAt!)
    const snapUnknown = await h.snapshot();
    expect(snapUnknown.items[0]).toEqual({
      threadId: "thr_a",
      runStartedAt: null,
      progress: { kind: "indeterminate" },
    });

    // Case B: clear KV & simulate cold start with turn/started + normalized BB planSteps item
    h.kvData.clear();
    h.eventsByThread.set("thr_a", [
      { seq: 12, type: "turn/started", createdAt: NOW - 45_000, data: {} },
      {
        seq: 13,
        type: "turn/plan/updated",
        createdAt: NOW - 10_000,
        data: {
          item: {
            type: "planSteps",
            steps: [
              { step: "Hidden step 1", status: "completed" },
              { step: "Hidden step 2", status: "active" },
              { step: "Hidden step 3", status: "pending" },
            ],
          },
        },
      },
    ]);
    // New harness reading from cold start
    const h2 = createHarness();
    h2.threadList.push(h.threadList[0]);
    h2.eventsByThread.set("thr_a", h.eventsByThread.get("thr_a")!);
    const snapHydrated = await h2.snapshot();
    expect(snapHydrated.items[0]).toEqual({
      threadId: "thr_a",
      runStartedAt: NOW - 45_000,
      progress: { kind: "determinate", completed: 1, total: 3 },
    });
  });

  it("does not drop trailing plan events that arrive while a hydration is already in flight", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let callCount = 0;
    const kvData = new Map<string, unknown>();
    const handlers = new Map<string, Array<(payload: any) => void>>();
    let registeredSnapshot: ((input: { projectId: string }, ctx?: any) => Promise<any>) | null = null;
    const events: any[] = [
      { seq: 5, type: "turn/started", createdAt: NOW - 10_000, data: {} },
      { seq: 6, type: "turn/plan/updated", createdAt: NOW - 8_000, data: { plan: [{ status: "completed" }, { status: "active" }, { status: "pending" }] } },
    ];

    const bb = {
      log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
      storage: {
        kv: {
          get: async (k: string) => kvData.get(k),
          set: async (k: string, v: unknown) => { kvData.set(k, v); },
          delete: async (k: string) => { kvData.delete(k); },
          list: async (p: string) => [...kvData.keys()].filter((k) => k.startsWith(p)),
        },
      },
      events: {
        on: (name: string, fn: (payload: any) => void) => {
          handlers.set(name, [...(handlers.get(name) ?? []), fn]);
        },
      },
      rpc: {
        experimental_invalidate: () => undefined,
        register: (_c: unknown, impl: { snapshot: (input: { projectId: string }) => Promise<any> }) => { registeredSnapshot = impl.snapshot; },
      },
      sdk: {
        threads: {
          list: async () => [
            { id: "thr_a", projectId: "proj_a", archivedAt: null, deletedAt: null, updatedAt: NOW - 500, hasPendingInteraction: false, parentThreadId: null, parentNotifications: "auto", runtime: { displayStatus: "active" } },
          ],
          events: {
            list: async ({ types, afterSeq }: { types?: readonly string[]; afterSeq?: string }) => {
              callCount += 1;
              if (callCount <= 2) await firstGate;
              const minSeq = afterSeq ? Number(afterSeq) : 0;
              return events.filter((e) => e.seq > minSeq && (!types || types.includes(e.type))).sort((a, b) => b.seq - a.seq);
            },
          },
        },
      },
    } as unknown as BbPluginApi;

    registerRunningProgress(bb, {
      snapshotTeam: async () => ({
        placements: new Map<string, Placement>([["thr_a", { kind: "agent", agent: "Builder", source: "manual" }]]),
        roles: ROLES, optedOut: [], teamNames: {}, edges: {}, chiefId: null,
      }),
      isPrivateRole: async () => false,
      now: () => NOW,
    });

    const emitEvent = (seq: number) => {
      for (const fn of handlers.get("experimental_thread.events") ?? []) {
        fn({ thread: { id: "thr_a", runtime: { displayStatus: "active" } }, sequence: seq });
      }
    };

    // Start first hydration (blocked on firstGate)
    emitEvent(6);
    await new Promise((r) => setTimeout(r, 10));

    // A newer plan update arrives WHILE first hydration is still in flight
    events.push({
      seq: 9,
      type: "turn/plan/updated",
      createdAt: NOW - 1_000,
      data: { plan: [{ status: "completed" }, { status: "completed" }, { status: "completed" }] },
    });
    emitEvent(9);

    // Release first hydration -> trailing hydration for seq 9 must run automatically
    releaseFirst();
    await new Promise((r) => setTimeout(r, 30));

    const snap = await registeredSnapshot!({ projectId: "proj_a" }, {
      experimental_caller: { kind: "client" },
      experimental_user: { id: "user_owner" },
      experimental_signal: new AbortController().signal,
    });
    expect(snap.items[0]?.progress).toEqual({ kind: "determinate", completed: 3, total: 3 });
  });

  it("preserves launching turn start for continuous background work while clearing the completed turn's 100% plan", async () => {
    const h = createHarness();
    h.threadList.push({
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      createdAt: NOW - 86_400_000,
      updatedAt: NOW - 1_000,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "idle" },
      activity: {
        activeBackgroundAgentCount: 1,
        activeBackgroundCommandCount: 0,
        activePlanModeCount: 0,
        activeWorkflowCount: 0,
      },
    });
    h.eventsByThread.set("thr_a", [
      { seq: 15, type: "turn/started", scope: { kind: "turn", turnId: "turn_1" }, createdAt: NOW - 20_000, data: {} },
      { seq: 18, type: "turn/plan/updated", scope: { kind: "turn", turnId: "turn_1" }, createdAt: NOW - 10_000, data: { plan: [{ status: "completed" }] } },
      { seq: 20, type: "turn/completed", scope: { kind: "turn", turnId: "turn_1" }, createdAt: NOW - 5_000, data: {} },
    ]);

    const snap = await h.snapshot("proj_a");
    expect(snap.items).toEqual([
      {
        threadId: "thr_a",
        runStartedAt: NOW - 20_000,
        progress: { kind: "indeterminate" },
      },
    ]);
  });

  it("keeps launching turn start on live thread.idle with active background work while clearing completed plan", async () => {
    const h = createHarness();
    h.threadList.push({
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "idle" },
      activity: { activeBackgroundAgentCount: 1, activeBackgroundCommandCount: 0, activePlanModeCount: 0, activeWorkflowCount: 0 },
    });
    h.eventsByThread.set("thr_a", [
      { seq: 10, type: "turn/started", scope: { kind: "turn", turnId: "t1" }, createdAt: NOW - 20_000, data: {} },
      { seq: 12, type: "turn/plan/updated", scope: { kind: "turn", turnId: "t1" }, createdAt: NOW - 10_000, data: { plan: [{ status: "completed" }] } },
    ]);
    h.emit("thread.active", { thread: { id: "thr_a", projectId: "proj_a" } });
    await new Promise((r) => setTimeout(r, 20));

    h.emit("thread.idle", {
      thread: { id: "thr_a", projectId: "proj_a", runtime: { displayStatus: "idle" }, activeBackgroundAgentCount: 1 },
    });
    await new Promise((r) => setTimeout(r, 20));

    const snap = await h.snapshot("proj_a");
    expect(snap.items).toEqual([
      { threadId: "thr_a", runStartedAt: NOW - 20_000, progress: { kind: "indeterminate" } },
    ]);
  });

  it("returns unknown elapsed when turn/started and turn/completed belong to unrelated turns (broken provenance)", async () => {
    const h = createHarness();
    h.threadList.push({
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "idle" },
      activity: { activeBackgroundAgentCount: 1, activeBackgroundCommandCount: 0, activePlanModeCount: 0, activeWorkflowCount: 0 },
    });
    h.eventsByThread.set("thr_a", [
      { seq: 5, type: "turn/started", scope: { kind: "turn", turnId: "turn_old" }, createdAt: NOW - 90_000, data: {} },
      { seq: 20, type: "turn/completed", scope: { kind: "turn", turnId: "turn_other" }, createdAt: NOW - 5_000, data: {} },
    ]);

    const snap = await h.snapshot("proj_a");
    expect(snap.items).toEqual([
      { threadId: "thr_a", runStartedAt: null, progress: { kind: "indeterminate" } },
    ]);
  });

  it("prefers actual background task startedAt when present", async () => {
    const h = createHarness();
    h.threadList.push({
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "idle" },
      activity: { activeBackgroundAgentCount: 1, activeBackgroundCommandCount: 0, activePlanModeCount: 0, activeWorkflowCount: 0 },
    });
    h.eventsByThread.set("thr_a", [
      { seq: 15, type: "turn/started", scope: { kind: "turn", turnId: "t1" }, createdAt: NOW - 40_000, data: {} },
      { seq: 17, type: "item/backgroundTask/progress", scope: { kind: "turn", turnId: "t1" }, createdAt: NOW - 15_000, data: { item: { script: { startedAt: NOW - 18_000 } } } },
      { seq: 20, type: "turn/completed", scope: { kind: "turn", turnId: "t1" }, createdAt: NOW - 5_000, data: {} },
    ]);

    const snap = await h.snapshot("proj_a");
    expect(snap.items).toEqual([
      { threadId: "thr_a", runStartedAt: NOW - 18_000, progress: { kind: "indeterminate" } },
    ]);
  });

  it("enforces host caller/user authorization boundary and withholds records for non-client, unknown-project, or second-user callers", async () => {
    const h = createHarness();
    h.threadList.push(
      { id: "thr_a", projectId: "proj_a", archivedAt: null, deletedAt: null, updatedAt: NOW - 500, hasPendingInteraction: false, parentThreadId: null, parentNotifications: "auto", runtime: { displayStatus: "active" } },
    );

    const ownerSnap = await h.snapshot("proj_a", h.defaultCtx);
    expect(ownerSnap.items.map((i: any) => i.threadId)).toEqual(["thr_a"]);

    const pluginSnap = await h.snapshot("proj_a", {
      experimental_caller: { kind: "plugin", pluginId: "other-plugin" },
      experimental_user: { id: "user_owner" },
      experimental_signal: new AbortController().signal,
    });
    expect(pluginSnap.items).toEqual([]);

    const emptyUserSnap = await h.snapshot("proj_a", {
      experimental_caller: { kind: "client" },
      experimental_user: { id: "" },
      experimental_signal: new AbortController().signal,
    });
    expect(emptyUserSnap.items).toEqual([]);

    const missingProjSnap = await h.snapshot("proj_missing", h.defaultCtx);
    expect(missingProjSnap.items).toEqual([]);
  });

  it("clears older saved start when persisted record sees completion for a different turn after saved cursor", async () => {
    const h = createHarness();
    h.kvData.set("run-progress:thr_a", {
      runStartedAt: NOW - 90_000,
      runStartedSource: "turn",
      turnSeq: 10,
      turnId: "turn_1",
      completed: 1,
      total: 1,
      cursor: 18,
      projectId: "proj_a",
    });
    h.threadList.push({
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "idle" },
      activity: { activeBackgroundAgentCount: 1, activeBackgroundCommandCount: 0, activePlanModeCount: 0, activeWorkflowCount: 0 },
    });
    h.eventsByThread.set("thr_a", [
      { seq: 20, type: "turn/completed", scope: { kind: "turn", turnId: "turn_2" }, createdAt: NOW - 4_000, data: {} },
    ]);

    const snap = await h.snapshot("proj_a");
    expect(snap.items).toEqual([
      { threadId: "thr_a", runStartedAt: null, progress: { kind: "indeterminate" } },
    ]);
  });

  it("suppresses stale persisted progress on transient history-read failure and rehydrates safely on recovery", async () => {
    let failReads = true;
    const h = createHarness({
      onEventsList: () => {
        if (failReads) throw new Error("Transient DB error");
      },
    });
    h.kvData.set("run-progress:thr_a", {
      runStartedAt: NOW - 30_000,
      runStartedSource: "turn",
      turnSeq: 15,
      turnId: "turn_1",
      completed: 1,
      total: 1,
      cursor: 18,
      projectId: "proj_a",
    });
    h.threadList.push({
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "idle" },
      activity: { activeBackgroundAgentCount: 1, activeBackgroundCommandCount: 0, activePlanModeCount: 0, activeWorkflowCount: 0 },
    });
    h.eventsByThread.set("thr_a", [
      { seq: 15, type: "turn/started", scope: { kind: "turn", turnId: "turn_1" }, createdAt: NOW - 30_000, data: {} },
      { seq: 18, type: "turn/plan/updated", scope: { kind: "turn", turnId: "turn_1" }, createdAt: NOW - 15_000, data: { plan: [{ status: "completed" }] } },
      { seq: 20, type: "turn/completed", scope: { kind: "turn", turnId: "turn_1" }, createdAt: NOW - 5_000, data: {} },
    ]);

    // 1. Transient failure: must suppress stale 1/1 immediately (indeterminate, unknown elapsed)
    const snapDuringFailure = await h.snapshot("proj_a");
    expect(snapDuringFailure.items).toEqual([
      { threadId: "thr_a", runStartedAt: null, progress: { kind: "indeterminate" } },
    ]);

    // 2. Recovery: next snapshot rehydrates cleanly and returns proven launching turn start + indeterminate
    failReads = false;
    const snapAfterRecovery = await h.snapshot("proj_a");
    expect(snapAfterRecovery.items).toEqual([
      { threadId: "thr_a", runStartedAt: NOW - 30_000, progress: { kind: "indeterminate" } },
    ]);
  });

  it("invalidates stale progress after a transient event-history failure mid-run and rehydrates on recovery", async () => {
    let failReads = false;
    const h = createHarness({
      onEventsList: () => {
        if (failReads) throw new Error("Transient history error");
      },
    });
    h.threadList.push({
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "active" },
    });
    const events: any[] = [
      { seq: 1, type: "turn/started", scope: { kind: "turn", turnId: "t1" }, createdAt: NOW - 20_000, data: {} },
      { seq: 2, type: "turn/plan/updated", scope: { kind: "turn", turnId: "t1" }, createdAt: NOW - 15_000, data: { plan: [{ status: "active" }, { status: "pending" }] } },
    ];
    h.eventsByThread.set("thr_a", events);

    // 1. Initial snapshot shows 0/2
    const snap0 = await h.snapshot("proj_a");
    expect(snap0.items[0]?.progress).toEqual({ kind: "determinate", completed: 0, total: 2 });

    // 2. Step completes (1/2), but event-history read fails transiently
    events.push({ seq: 5, type: "turn/plan/updated", scope: { kind: "turn", turnId: "t1" }, createdAt: NOW - 2_000, data: { plan: [{ status: "completed" }, { status: "active" }] } });
    failReads = true;
    h.invalidations.length = 0;
    h.emit("experimental_thread.events", { thread: { id: "thr_a", projectId: "proj_a", runtime: { displayStatus: "active" } }, sequence: 5 });
    await new Promise((r) => setTimeout(r, 20));
    expect(h.invalidations).toContainEqual(["running-progress"]);

    // 3. Snapshot while still failing suppresses stale 0/2
    const snapFail = await h.snapshot("proj_a");
    expect(snapFail.items[0]?.progress).toEqual({ kind: "indeterminate" });

    // 4. History recovers -> next snapshot rehydrates cleanly to 1/2!
    failReads = false;
    const snapRecovered = await h.snapshot("proj_a");
    expect(snapRecovered.items[0]).toEqual({
      threadId: "thr_a",
      runStartedAt: NOW - 20_000,
      progress: { kind: "determinate", completed: 1, total: 2 },
    });
  });

  it.each([
    {
      name: "newer script exits first -> surviving older script start is restored",
      exitOrder: ["newer", "older"] as const,
      afterFirstExit: NOW - 600_000,
    },
    {
      name: "older script exits first -> surviving newer script start takes over",
      exitOrder: ["older", "newer"] as const,
      afterFirstExit: NOW - 20_000,
    },
  ])("reconciles overlapping scripts, foreground interleaving, and last task exit with warm === cold on every transition ($name)", async ({ exitOrder, afterFirstExit }) => {
    const warm = createHarness();
    const row = {
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "idle" },
      activity: { activeBackgroundAgentCount: 0, activeBackgroundCommandCount: 2, activePlanModeCount: 0, activeWorkflowCount: 0 },
    };
    const older = NOW - 600_000;
    const newer = NOW - 20_000;
    const mid = NOW - 120_000;
    const starts: Record<string, number> = { older, newer, mid };
    const taskEvent = (seq: number, kind: "progress" | "completed", id: string, at: number) => ({
      seq,
      type: `item/backgroundTask/${kind}`,
      scope: { kind: "turn", turnId: "launch" },
      createdAt: at,
      data: { item: { id, script: { jobId: id, startedAt: starts[id] }, taskStatus: kind === "completed" ? "completed" : "running" } },
    });

    const events: any[] = [
      { seq: 1, type: "turn/started", scope: { kind: "turn", turnId: "launch" }, createdAt: older - 1_000, data: {} },
      taskEvent(2, "progress", "older", older),
      taskEvent(3, "progress", "newer", newer),
      { seq: 4, type: "turn/completed", scope: { kind: "turn", turnId: "launch" }, createdAt: NOW - 10_000, data: {} },
    ];
    warm.threadList.push(row);
    warm.eventsByThread.set("thr_a", events);

    async function assertWarmEqualsCold(expectedStart: number | null) {
      const cold = createHarness();
      cold.threadList.push({ ...row, activity: { ...row.activity }, runtime: { ...row.runtime } });
      cold.eventsByThread.set("thr_a", [...events]);
      const warmSnap = await warm.snapshot("proj_a");
      const coldSnap = await cold.snapshot("proj_a");
      expect(warmSnap.items).toEqual(coldSnap.items);
      if (expectedStart !== undefined) {
        expect(warmSnap.items[0]?.runStartedAt).toBe(expectedStart);
      }
    }

    // Step 1: Both older (10m) and newer (20s) running -> earliest active start (10m)
    await assertWarmEqualsCold(older);

    // Step 2: Foreground follow-up interleaves and finishes while both scripts continue
    row.runtime.displayStatus = "active";
    events.push({ seq: 5, type: "turn/started", scope: { kind: "turn", turnId: "followup" }, createdAt: NOW - 8_000, data: {} });
    warm.emit("thread.active", { thread: { id: "thr_a", projectId: "proj_a" } });
    await new Promise((r) => setTimeout(r, 20));

    row.runtime.displayStatus = "idle";
    events.push({ seq: 6, type: "turn/completed", scope: { kind: "turn", turnId: "followup" }, createdAt: NOW - 6_000, data: {} });
    warm.emit("thread.idle", { thread: { id: "thr_a", projectId: "proj_a", runtime: { displayStatus: "idle" }, activeBackgroundCommandCount: 2 } });
    await new Promise((r) => setTimeout(r, 20));
    await assertWarmEqualsCold(older);

    // Step 3: First script completes -> surviving script's start takes over immediately (warm === cold!)
    events.push(taskEvent(7, "completed", exitOrder[0], NOW - 3_000));
    row.activity.activeBackgroundCommandCount = 1;
    warm.emit("experimental_thread.events", { thread: row, sequence: 7 });
    await new Promise((r) => setTimeout(r, 20));
    await assertWarmEqualsCold(afterFirstExit);

    // Step 4: Last script exits -> no stale script timer; provenance falls back to latest turn (followup) warm === cold!
    events.push(taskEvent(8, "completed", exitOrder[1], NOW - 1_000));
    row.activity.activeBackgroundCommandCount = 0;
    row.activity.activeBackgroundAgentCount = 1;
    warm.emit("experimental_thread.events", { thread: row, sequence: 8 });
    await new Promise((r) => setTimeout(r, 20));
    await assertWarmEqualsCold(NOW - 8_000);
  });

  it("treats truncated background history as unknown (null) across warm and cold paths instead of attributing an unrelated follow-up turn", async () => {
    const older = NOW - 600_000;
    const newer = NOW - 20_000;
    const followup = NOW - 8_000;
    const row = {
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "idle" },
      activity: { activeBackgroundAgentCount: 0, activeBackgroundCommandCount: 2, activePlanModeCount: 0, activeWorkflowCount: 0 },
    };
    const task = (seq: number, id: string, start: number, type: "progress" | "completed", at: number) => ({
      seq,
      type: `item/backgroundTask/${type}`,
      scope: { kind: "turn", turnId: "launch" },
      createdAt: at,
      data: { item: { id, script: { jobId: id, startedAt: start }, taskStatus: type === "completed" ? "completed" : "running" } },
    });
    const events: any[] = [
      { seq: 1, type: "turn/started", scope: { kind: "turn", turnId: "launch" }, createdAt: older - 1_000, data: {} },
      task(2, "older", older, "progress", older),
      task(3, "newer", newer, "progress", newer),
      { seq: 4, type: "turn/completed", scope: { kind: "turn", turnId: "launch" }, createdAt: newer + 1_000, data: {} },
      { seq: 5, type: "turn/started", scope: { kind: "turn", turnId: "followup" }, createdAt: followup, data: {} },
      { seq: 6, type: "turn/completed", scope: { kind: "turn", turnId: "followup" }, createdAt: followup + 1_000, data: {} },
    ];

    const warm = createHarness();
    warm.threadList.push(row);
    warm.eventsByThread.set("thr_a", events);
    expect((await warm.snapshot("proj_a")).items[0]?.runStartedAt).toBe(older);

    // Push > 500 events (exceeding MAX_BG_PAGES * 100), pushing `older` out of the bounded window, then complete `newer`
    for (let i = 0; i < 505; i++) {
      events.push(task(7 + i, "newer", newer, "progress", NOW - 6_000 + i));
    }
    events.push(task(512, "newer", newer, "completed", NOW - 1_000));
    row.activity.activeBackgroundCommandCount = 1;
    warm.emit("experimental_thread.events", { thread: row, sequence: 512 });
    await new Promise((r) => setTimeout(r, 25));

    const cold = createHarness();
    cold.threadList.push({ ...row, activity: { ...row.activity } });
    cold.eventsByThread.set("thr_a", [...events]);

    const warmStart = (await warm.snapshot("proj_a")).items[0]?.runStartedAt;
    const coldStart = (await cold.snapshot("proj_a")).items[0]?.runStartedAt;
    // Must NEVER fall back to unrelated followup (NOW - 8_000); both warm and cold fail closed to null!
    expect(warmStart).toBeNull();
    expect(coldStart).toBeNull();
  });

  it.each([
    { name: "0 visible active tasks in truncated window", visibleActiveCount: 0 },
    { name: "1 visible newer active task with older unseen task", visibleActiveCount: 1 },
  ])("fails closed to unknown (null) on truncated history before selecting any timestamp ($name)", async ({ visibleActiveCount }) => {
    const older = NOW - 600_000;
    const row = {
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "idle" },
      activity: { activeBackgroundAgentCount: 1 + visibleActiveCount, activeBackgroundCommandCount: 0, activePlanModeCount: 0, activeWorkflowCount: 0 },
    };
    const events: any[] = [
      { seq: 1, type: "turn/started", scope: { kind: "turn", turnId: "t1" }, createdAt: older - 1_000, data: {} },
      { seq: 2, type: "item/started", scope: { kind: "turn", turnId: "t1" }, createdAt: older, data: { item: { id: "bg_unseen_older", type: "backgroundTask", taskType: "local_bash", status: "pending" } } },
      { seq: 3, type: "turn/completed", scope: { kind: "turn", turnId: "t1" }, createdAt: older + 2_000, data: {} },
    ];
    // Push 505 regular item/started events so bg_unseen_older is pushed past the 5x100 bounded window
    for (let i = 0; i < 505; i++) {
      events.push({ seq: 4 + i, type: "item/started", scope: { kind: "turn", turnId: "t2" }, createdAt: NOW - 50_000 + i, data: { item: { id: `tool_${i}`, type: "toolCall" } } });
    }
    let nextSeq = 509;
    // Add 0, 1, or 2 newer active backgroundTask starts inside the truncated window
    for (let k = 0; k < visibleActiveCount; k++) {
      events.push({
        seq: nextSeq++,
        type: "item/started",
        scope: { kind: "turn", turnId: "t2" },
        createdAt: NOW - 20_000 + k * 2_000,
        data: { item: { id: `bg_newer_${k}`, type: "backgroundTask", taskType: "local_agent", status: "pending" } },
      });
    }
    events.push({ seq: nextSeq, type: "turn/completed", scope: { kind: "turn", turnId: "t2" }, createdAt: NOW - 5_000, data: {} });

    const warm = createHarness();
    warm.threadList.push(row);
    warm.eventsByThread.set("thr_a", events);
    warm.emit("experimental_thread.events", { thread: row, sequence: nextSeq });
    await new Promise((r) => setTimeout(r, 25));

    const cold = createHarness();
    cold.threadList.push({ ...row, activity: { ...row.activity } });
    cold.eventsByThread.set("thr_a", [...events]);

    // Completeness must be established BEFORE selecting any timestamp -> both warm & cold return null!
    expect((await warm.snapshot("proj_a")).items[0]?.runStartedAt).toBeNull();
    expect((await cold.snapshot("proj_a")).items[0]?.runStartedAt).toBeNull();
  });

  it.each([
    { totalMatchingEvents: 499, expectKnown: true },
    { totalMatchingEvents: 500, expectKnown: true },
    { totalMatchingEvents: 501, expectKnown: false },
  ])("handles exact 499/500/501 matching-event boundary accurately on warm and cold paths (total=$totalMatchingEvents)", async ({ totalMatchingEvents, expectKnown }) => {
    const older = NOW - 600_000;
    const row = {
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "idle" },
      activity: { activeBackgroundAgentCount: 1, activeBackgroundCommandCount: 0, activePlanModeCount: 0, activeWorkflowCount: 0 },
    };
    // 1 backgroundTask item/started at seq 2 + (totalMatchingEvents - 1) filler item/started events
    const events: any[] = [
      { seq: 1, type: "turn/started", scope: { kind: "turn", turnId: "t1" }, createdAt: older - 1_000, data: {} },
      { seq: 2, type: "item/started", scope: { kind: "turn", turnId: "t1" }, createdAt: older, data: { item: { id: "bg_exact", type: "backgroundTask", taskType: "local_bash", status: "pending" } } },
    ];
    let seq = 3;
    for (let i = 0; i < totalMatchingEvents - 1; i++) {
      events.push({ seq: seq++, type: "item/started", scope: { kind: "turn", turnId: "t1" }, createdAt: older + 1_000 + i, data: { item: { id: `tool_${i}`, type: "toolCall" } } });
    }
    events.push({ seq, type: "turn/completed", scope: { kind: "turn", turnId: "t1" }, createdAt: NOW - 5_000, data: {} });

    const warm = createHarness();
    warm.threadList.push(row);
    warm.eventsByThread.set("thr_a", events);
    warm.emit("experimental_thread.events", { thread: row, sequence: seq });
    await new Promise((r) => setTimeout(r, 25));

    const cold = createHarness();
    cold.threadList.push({ ...row, activity: { ...row.activity } });
    cold.eventsByThread.set("thr_a", [...events]);

    const expected = expectKnown ? older : null;
    expect((await warm.snapshot("proj_a")).items[0]?.runStartedAt).toBe(expected);
    expect((await cold.snapshot("proj_a")).items[0]?.runStartedAt).toBe(expected);
  });

  it("fails closed to unknown (null) when the 500-event truncation lookahead probe fails", async () => {
    const older = NOW - 600_000;
    const events: any[] = [
      { seq: 1, type: "turn/started", scope: { kind: "turn", turnId: "t1" }, createdAt: older - 1_000, data: {} },
      { seq: 2, type: "item/started", scope: { kind: "turn", turnId: "t1" }, createdAt: older, data: { item: { id: "bg_exact", type: "backgroundTask", taskType: "local_bash", status: "pending" } } },
    ];
    let seq = 3;
    for (let i = 0; i < 499; i++) {
      events.push({ seq: seq++, type: "item/started", scope: { kind: "turn", turnId: "t1" }, createdAt: older + 1_000 + i, data: { item: { id: `tool_${i}`, type: "toolCall" } } });
    }
    events.push({ seq, type: "turn/completed", scope: { kind: "turn", turnId: "t1" }, createdAt: NOW - 5_000, data: {} });

    const h = createHarness({
      onEventsList: ({ types, beforeSeq, limit }) => {
        // Fail specifically on the 1-event lookahead probe (beforeSeq set + limit === "1" + bg types)
        if (beforeSeq !== undefined && limit === "1" && types?.includes("item/started")) {
          throw new Error("Lookahead probe failed");
        }
      },
    });
    h.threadList.push({
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "idle" },
      activity: { activeBackgroundAgentCount: 1, activeBackgroundCommandCount: 0, activePlanModeCount: 0, activeWorkflowCount: 0 },
    });
    h.eventsByThread.set("thr_a", events);

    const snap = await h.snapshot("proj_a");
    expect(snap.items).toEqual([
      { threadId: "thr_a", runStartedAt: null, progress: { kind: "indeterminate" } },
    ]);
  });

  it("uses real BB item/started (backgroundTask) + item/backgroundTask/completed with zero progress events across follow-up turns and both completion orders", async () => {
    const older = NOW - 600_000;
    const newer = NOW - 20_000;
    const followup = NOW - 8_000;
    const row = {
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "idle" },
      activity: { activeBackgroundAgentCount: 1, activeBackgroundCommandCount: 1, activePlanModeCount: 0, activeWorkflowCount: 0 },
    };
    // Exact real BB schema (zero item/backgroundTask/progress events, no script.startedAt)
    const events: any[] = [
      { seq: 1, type: "turn/started", scope: { kind: "turn", turnId: "t1" }, createdAt: older - 2_000, data: {} },
      { seq: 2, type: "item/started", scope: { kind: "turn", turnId: "t1" }, createdAt: older - 1_500, data: { item: { id: "msg_1", type: "agentMessage" } } },
      { seq: 3, type: "item/started", scope: { kind: "turn", turnId: "t1" }, createdAt: older, data: { item: { id: "bg_bash_1", type: "backgroundTask", taskType: "local_bash", status: "pending" } } },
      { seq: 4, type: "item/started", scope: { kind: "turn", turnId: "t1" }, createdAt: newer, data: { item: { id: "bg_agent_2", type: "backgroundTask", taskType: "local_agent", status: "pending" } } },
      { seq: 5, type: "turn/completed", scope: { kind: "turn", turnId: "t1" }, createdAt: newer + 1_000, data: {} },
    ];

    const warm = createHarness();
    warm.threadList.push(row);
    warm.eventsByThread.set("thr_a", events);

    // Initial snapshot: oldest active backgroundTask (bg_bash_1 at older = 10m)
    expect((await warm.snapshot("proj_a")).items[0]?.runStartedAt).toBe(older);

    // Follow-up turn starts & completes while both background tasks continue
    row.runtime.displayStatus = "active";
    events.push({ seq: 6, type: "turn/started", scope: { kind: "turn", turnId: "t2" }, createdAt: followup, data: {} });
    warm.emit("thread.active", { thread: { id: "thr_a", projectId: "proj_a" } });
    await new Promise((r) => setTimeout(r, 20));

    row.runtime.displayStatus = "idle";
    events.push({ seq: 7, type: "turn/completed", scope: { kind: "turn", turnId: "t2" }, createdAt: followup + 2_000, data: {} });
    warm.emit("thread.idle", { thread: { id: "thr_a", projectId: "proj_a", runtime: { displayStatus: "idle" }, activeBackgroundAgentCount: 1, activeBackgroundCommandCount: 1 } });
    await new Promise((r) => setTimeout(r, 20));

    // Must keep 10m bg_bash_1, NOT 8s follow-up!
    expect((await warm.snapshot("proj_a")).items[0]?.runStartedAt).toBe(older);

    // Older bg_bash_1 completes -> surviving newer bg_agent_2 (20s) takes over warm === cold!
    events.push({ seq: 8, type: "item/backgroundTask/completed", scope: { kind: "turn", turnId: "t1" }, createdAt: NOW - 1_000, data: { item: { id: "bg_bash_1", type: "backgroundTask", taskType: "local_bash", status: "completed" } } });
    row.activity.activeBackgroundCommandCount = 0;
    warm.emit("experimental_thread.events", { thread: row, sequence: 8 });
    await new Promise((r) => setTimeout(r, 20));

    const cold = createHarness();
    cold.threadList.push({ ...row, activity: { ...row.activity } });
    cold.eventsByThread.set("thr_a", [...events]);
    expect((await warm.snapshot("proj_a")).items[0]?.runStartedAt).toBe(newer);
    expect((await cold.snapshot("proj_a")).items[0]?.runStartedAt).toBe(newer);
  });

  it("keeps elapsed steady at the oldest running script when two scripts emit alternating progress events", async () => {
    const older = NOW - 600_000;
    const newer = NOW - 120_000;
    const row = {
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "idle" },
      activity: { activeBackgroundAgentCount: 0, activeBackgroundCommandCount: 2, activePlanModeCount: 0, activeWorkflowCount: 0 },
    };
    const events: any[] = [
      { seq: 1, type: "turn/started", scope: { kind: "turn", turnId: "launch" }, createdAt: older - 1_000, data: {} },
      { seq: 2, type: "item/backgroundTask/progress", scope: { kind: "turn", turnId: "launch" }, createdAt: older, data: { item: { id: "s1", script: { startedAt: older } } } },
      { seq: 3, type: "item/backgroundTask/progress", scope: { kind: "turn", turnId: "launch" }, createdAt: newer, data: { item: { id: "s2", script: { startedAt: newer } } } },
      { seq: 4, type: "turn/completed", scope: { kind: "turn", turnId: "launch" }, createdAt: newer + 1_000, data: {} },
    ];

    const h = createHarness();
    h.threadList.push(row);
    h.eventsByThread.set("thr_a", events);

    // Alternating progress updates from s2 (2m) and s1 (10m) must stay steady at 10m (older)
    for (let i = 0; i < 4; i++) {
      const seq = 5 + i;
      const isNewer = i % 2 === 0;
      events.push({
        seq,
        type: "item/backgroundTask/progress",
        scope: { kind: "turn", turnId: "launch" },
        createdAt: NOW - 4_000 + i * 500,
        data: { item: { id: isNewer ? "s2" : "s1", script: { startedAt: isNewer ? newer : older } } },
      });
      h.emit("experimental_thread.events", { thread: row, sequence: seq });
      await new Promise((r) => setTimeout(r, 20));
      expect((await h.snapshot("proj_a")).items[0]?.runStartedAt).toBe(older);
    }
  });

  it("paginates completely beyond 4,000 idle threads without silently omitting running agents", async () => {
    const h = createHarness();
    for (let i = 0; i < 4005; i++) {
      h.threadList.push({
        id: `thr_idle_${i}`,
        projectId: "proj_a",
        archivedAt: null,
        deletedAt: null,
        updatedAt: NOW - 5_000,
        hasPendingInteraction: false,
        parentThreadId: null,
        parentNotifications: "auto",
        runtime: { displayStatus: "idle" },
      });
    }
    h.threadList.push({
      id: "thr_page21",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "active" },
    });
    h.eventsByThread.set("thr_page21", [
      { seq: 1, type: "turn/started", createdAt: NOW - 12_000, data: {} },
    ]);

    const snap = await h.snapshot("proj_a");
    expect(snap.items).toEqual([
      { threadId: "thr_page21", runStartedAt: NOW - 12_000, progress: { kind: "indeterminate" } },
    ]);
  });

  it("scopes snapshot RPC strictly to the requested projectId", async () => {
    const h = createHarness();
    h.threadList.push(
      { id: "thr_a", projectId: "proj_a", archivedAt: null, deletedAt: null, updatedAt: NOW - 500, hasPendingInteraction: false, parentThreadId: null, parentNotifications: "auto", runtime: { displayStatus: "active" } },
      { id: "thr_b_other_proj", projectId: "proj_b", archivedAt: null, deletedAt: null, updatedAt: NOW - 500, hasPendingInteraction: false, parentThreadId: null, parentNotifications: "auto", runtime: { displayStatus: "active" } },
    );

    const snapA = await h.snapshot("proj_a");
    expect(snapA.items.map((i: any) => i.threadId)).toEqual(["thr_a"]);

    const snapB = await h.snapshot("proj_b");
    expect(snapB.items.map((i: any) => i.threadId)).toEqual(["thr_b_other_proj"]);
  });

  it("prefers recorded turn/started timestamp when thread.active notification arrives late", async () => {
    const h = createHarness();
    h.threadList.push({
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "active" },
    });
    // turn/started was recorded 2.5s before thread.active arrived
    h.eventsByThread.set("thr_a", [
      { seq: 1, type: "turn/started", createdAt: NOW - 2_500, data: {} },
    ]);
    h.emit("thread.active", { thread: { id: "thr_a", projectId: "proj_a" } });
    await new Promise((r) => setTimeout(r, 20));

    const snap = await h.snapshot("proj_a");
    expect(snap.items[0]?.runStartedAt).toBe(NOW - 2_500);
  });

  it("does not overwrite a new run's estimated start on thread.active with a previous completed turn", async () => {
    const h = createHarness();
    h.threadList.push({
      id: "thr_a",
      projectId: "proj_a",
      archivedAt: null,
      deletedAt: null,
      updatedAt: NOW - 500,
      hasPendingInteraction: false,
      parentThreadId: null,
      parentNotifications: "auto",
      runtime: { displayStatus: "active" },
    });
    // Only the previous completed turn is in events so far; new turn/started hasn't persisted yet.
    h.eventsByThread.set("thr_a", [
      { seq: 1, type: "turn/started", scope: { kind: "turn", turnId: "old_turn" }, createdAt: NOW - 120_000, data: {} },
      { seq: 2, type: "turn/completed", scope: { kind: "turn", turnId: "old_turn" }, createdAt: NOW - 60_000, data: {} },
    ]);
    h.emit("thread.active", { thread: { id: "thr_a", projectId: "proj_a" } });
    await new Promise((r) => setTimeout(r, 20));

    const snap = await h.snapshot("proj_a");
    expect(snap.items[0]?.runStartedAt).toBe(NOW);
  });
});
