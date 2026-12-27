import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { posix } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  approvalInteraction, autoApprovalReceipt, BUILTIN_RULES, CAREFUL_POLICY, DEFAULT_POLICY, isBuiltinRule, isRedCategory,
  policyRule, policyRuleInput, policyState, RED_LINES, setModeInput, teamAsk,
  type AutoApprovalReceipt, type AutonomyMode, type AutonomyTier, type BuiltinRuleId, type DecisionCategory,
  type PolicyRule, type PolicyRuleInput, type PolicyState, type RedCategory, type SetModeInput,
} from "./autonomy-policy-contract";
const formats = {
  summary: { label: "Summary format", question: "How should I summarise the result?", choices: ["Short bullets", "A short paragraph"] },
  comparison: { label: "Comparison format", question: "How should I compare the options?", choices: ["A table", "A list of pros and cons"] },
  preview: { label: "Preview order", question: "Which preview should I show first?", choices: ["Phone first", "Desktop first"] },
} as const;
import { assessPath, assessShell, type Assessment, type PathContext, type Unit } from "./autonomy-shell";

/**
 * Traffic-light approvals.
 *   green   runs by itself in every mode
 *   yellow  runs by itself with a receipt, unless the mode is Careful
 *   red     always waits for the user; no mode or saved rule changes that
 * Anything the classifier doesn't recognise is red.
 */

export type PolicyContext = PathContext & { policy: PolicyState; rules: readonly PolicyRule[]; now: number };

export type Classification = {
  autoApprove: boolean;
  tier: AutonomyTier;
  /** Null when a red decision is red only because it couldn't be recognised. */
  category: DecisionCategory | null;
  /** What allows it, when `autoApprove` is true. */
  ruleId: string | null;
  /** One plain sentence for the approval card. */
  reason: string;
  summary: string;
  /** The yellow steps. "Always allow" saves one of these signatures. */
  yellow: Unit[];
  /** For a team ask: the recommended choice. */
  answer: string | null;
};

// ---------------------------------------------------------------- classifier

const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1)}…` : text;
const oneLine = (text: string) => clip(text.replace(/\s+/g, " ").trim() || "Unknown request", 300);

function red(summary: string, reason: string, category: RedCategory | null = null): Classification {
  return { autoApprove: false, tier: "red", category, ruleId: null, reason, summary: oneLine(summary), yellow: [], answer: null };
}

const leaseCovers = ({ policy: { lease }, now }: PolicyContext, threadId: string) =>
  !!lease && now < lease.expiresAt && (!lease.threadIds || lease.threadIds.includes(threadId));

/** The mode that applies to one chat right now. A finished lease falls back to the saved mode. */
export function effectiveMode(context: PolicyContext, threadId: string): AutonomyMode {
  return leaseCovers(context, threadId) ? "hands-off-bounded" : context.policy.baseMode;
}

/** What lets one green or yellow step through, or null to ask. */
function authorityFor(unit: Unit, context: PolicyContext, threadId: string): string | null {
  const { policy, rules, now } = context;
  if (unit.ruleId === "builtin:commit-unknown-branch") return null;
  const tightenedAt = Object.hasOwn(policy.tightened, unit.ruleId) ? policy.tightened[unit.ruleId] : null;
  const saved = rules.find((rule) => rule.revokedAt === null && (rule.expiresAt === null || now < rule.expiresAt)
    && (rule.threadId === null || rule.threadId === threadId)
    && rule.category === unit.category && (rule.pattern === null || rule.pattern === unit.signature)
    && (tightenedAt === null || rule.createdAt > tightenedAt));
  if (saved) return saved.id;
  if (tightenedAt !== null) return null;
  if (unit.tier === "yellow" && effectiveMode(context, threadId) === "careful") return null;
  return unit.ruleId;
}

function decide(assessment: Assessment, summary: string, threadId: string, context: PolicyContext): Classification {
  if (assessment.tier === "red") {
    const { category, reason } = assessment;
    return red(summary, category ? `${RED_LINES[category]}. ${reason}` : reason, category);
  }
  const { tier, units } = assessment;
  const yellow = units.filter((unit) => unit.tier === "yellow");
  const main = yellow[0] ?? units.find((unit) => unit.category !== "read-only") ?? units[0];
  const granted = units.map((unit) => ({ unit, by: authorityFor(unit, context, threadId) }));
  const asks = granted.find(({ by }) => by === null);
  return {
    autoApprove: !asks, tier, category: main.category,
    ruleId: asks ? null : granted.find(({ unit }) => unit === main)!.by,
    reason: `${BUILTIN_RULES[(asks?.unit ?? main).ruleId]}.`,
    summary: oneLine(summary), yellow, answer: null,
  };
}

const FILE_READ = /^read$/i;
const FILE_WRITE = /^(edit|write)$/i;

/** Classifies one BB pending interaction from any provider. Never throws. */
export function classifyInteraction(interaction: unknown, context: PolicyContext): Classification {
  try {
    const parsed = approvalInteraction.safeParse(interaction);
    // Questions, plans, plugin cards and computer-use prompts are the user's to answer.
    if (!parsed.success) return red("A question or request for you", "Only you can answer this.", computerUse(interaction) ? "os-control" : null);
    const { threadId, payload: { subject, availableDecisions } } = parsed.data;
    if (!availableDecisions.includes("allow_once")) return red("A request for you", "It can't be allowed just once.");
    if (subject.kind === "command") return decide(assessShell(subject.command, subject.cwd, context), subject.command, threadId, context);
    // Both name a whole folder. Approving one would also cover `.env` or `.git/hooks` inside it,
    // and a grant can't be narrowed, so they wait for the user.
    if (subject.kind === "file_change") return red("Edit files", "It doesn't say exactly which files it changes.");
    if (subject.kind === "permission_grant") return red(`Access for ${subject.toolName ?? "this chat"}`, "It asks for a whole folder, which may hold secrets or settings.");
    if (subject.kind === "tool_use") {
      const title = subject.presentation.title ?? "";
      const summary = `${subject.tool} ${title}`;
      if (subject.presentation.badge?.tone === "destructive") return red(summary, "The tool is marked as destructive.", "destructive");
      const use = FILE_READ.test(subject.tool) ? "read" : FILE_WRITE.test(subject.tool) ? "write" : null;
      if (!use) return red(summary, "That tool isn't known to be safe.");
      // Some providers only give the file's name. Names like `config` could be anything.
      if (!title.includes("/") && !/\.\w+$/.test(title)) return red(summary, "It doesn't say which file.");
      return decide(assessPath(use, title, context), summary, threadId, context);
    }
    return red("A request for you", "It isn't known to be safe.");
  } catch {
    return red("A request for you", "It couldn't be checked.");
  }
}

function computerUse(interaction: unknown): boolean {
  const data = (interaction as { payload?: { data?: { serverName?: unknown; kind?: unknown } | null } } | null)?.payload?.data;
  return data?.serverName === "cua_repl" || data?.kind === "computer_use";
}

/**
 * Prose can't show what a "yes" would do, so only the fixed presentation
 * questions BB already offers (summary, comparison, preview) are answered,
 * word for word, with the recommended choice first. Everything else waits.
 */
export function classifyTeamAsk(ask: unknown, context: PolicyContext): Classification {
  try {
    const parsed = teamAsk.safeParse(ask);
    if (!parsed.success) return red("A question for you", "The question couldn't be read.");
    const { threadId, question, choices, category } = parsed.data;
    if (category && isRedCategory(category)) return red(question, `${RED_LINES[category]}.`, category);
    const known = Object.values(formats).some((format) => format.question === question && choices?.length === 2
      && [...choices].sort().join("\n") === [...format.choices].sort().join("\n"));
    if (category !== "presentation" || !known || !choices) return red(question, "Only you can answer this one.");
    const unit: Unit = { tier: "green", category, ruleId: "builtin:presentation", signature: `${question} → ${choices[0]}` };
    return { ...decide({ tier: "green", units: [unit] }, unit.signature, threadId, context), answer: choices[0] };
  } catch {
    return red("A question for you", "It couldn't be checked.");
  }
}

// ---------------------------------------------------------------- engine

type Db = ReturnType<BbPluginApi["storage"]["database"]>;
type Resolve = Parameters<BbPluginApi["sdk"]["threads"]["interactions"]["resolve"]>[0];

export type AutonomyDeps = {
  db: Db;
  /** `bb.sdk.threads.interactions.resolve` */
  resolveInteraction: (args: Resolve) => Promise<unknown>;
  /** Where this chat works. Throwing leaves the request for the user. */
  getContext: (threadId: string) => PathContext | Promise<PathContext>;
  onChange?: () => void;
  warn?: (message: string) => void;
  now?: () => number;
};

export type HandledInteraction =
  | { status: "approved"; receipt: AutoApprovalReceipt }
  | { status: "left-pending"; classification: Classification | null; reason: string }
  /** BB didn't confirm the approval. The receipt stays `unconfirmed` and nothing is retried. */
  | { status: "unconfirmed"; receipt: AutoApprovalReceipt };

const KEEP_RECEIPTS_MS = 30 * 24 * 60 * 60_000;
const storedReceipt = autoApprovalReceipt.extend({ builtins: z.string() });
const RECEIPT_COLUMNS = "id, at AS timestamp, thread_id AS threadId, provider_id AS providerId, tier, category, summary, rule_id AS ruleId, revocable, revoked_at AS revokedAt, outcome, builtins";
const RULE_COLUMNS = "id, category, pattern, thread_id AS threadId, created_at AS createdAt, expires_at AS expiresAt, revoked_at AS revokedAt";

export function createAutonomyEngine({ db, resolveInteraction, getContext, onChange, warn, now = Date.now }: AutonomyDeps) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS autonomy_policy (id INTEGER PRIMARY KEY CHECK (id = 1), state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS autonomy_rules (
      id TEXT PRIMARY KEY, category TEXT NOT NULL, pattern TEXT, thread_id TEXT,
      created_at INTEGER NOT NULL, expires_at INTEGER, revoked_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS autonomy_receipts (
      id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, at INTEGER NOT NULL, thread_id TEXT NOT NULL, provider_id TEXT,
      tier TEXT NOT NULL, category TEXT NOT NULL, summary TEXT NOT NULL, rule_id TEXT NOT NULL, builtins TEXT NOT NULL,
      revocable INTEGER NOT NULL, revoked_at INTEGER, outcome TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS autonomy_receipts_at ON autonomy_receipts (at);
  `);
  const sql = {
    policy: db.prepare("SELECT state FROM autonomy_policy WHERE id = 1"),
    savePolicy: db.prepare("INSERT INTO autonomy_policy VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET state = excluded.state"),
    rules: db.prepare(`SELECT ${RULE_COLUMNS} FROM autonomy_rules WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at, id`),
    addRule: db.prepare("INSERT INTO autonomy_rules VALUES (@id, @category, @pattern, @threadId, @createdAt, @expiresAt, NULL)"),
    revokeRule: db.prepare("UPDATE autonomy_rules SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL"),
    seen: db.prepare("SELECT 1 FROM autonomy_receipts WHERE request_id = ?"),
    addReceipt: db.prepare(`INSERT INTO autonomy_receipts VALUES
      (@id, @requestId, @timestamp, @threadId, @providerId, @tier, @category, @summary, @ruleId, @builtins, @revocable, NULL, 'unconfirmed')`),
    confirm: db.prepare("UPDATE autonomy_receipts SET outcome = 'approved' WHERE id = ?"),
    receipt: db.prepare(`SELECT ${RECEIPT_COLUMNS} FROM autonomy_receipts WHERE id = ?`),
    receipts: db.prepare(`SELECT ${RECEIPT_COLUMNS} FROM autonomy_receipts ORDER BY at DESC, rowid DESC LIMIT ? OFFSET ?`),
    revokeReceipt: db.prepare("UPDATE autonomy_receipts SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL"),
    prune: db.prepare("DELETE FROM autonomy_receipts WHERE at < ?"),
  };

  function readPolicy(strict = false): PolicyState {
    const row = sql.policy.get() as { state: string } | undefined;
    if (!row) return DEFAULT_POLICY;
    try { return policyState.parse(JSON.parse(row.state)); } catch {
      if (strict) throw new Error("Unreadable approval settings");
      warn?.("Couldn't read the saved approval settings. Using Careful.");
      return CAREFUL_POLICY;
    }
  }
  const savePolicy = (state: PolicyState) => { sql.savePolicy.run(JSON.stringify(policyState.parse(state))); };
  const activeRules = () => sql.rules.all(now()).flatMap((row) => {
    const rule = policyRule.safeParse(row);
    return rule.success ? [rule.data] : [];
  });
  const readReceipt = (row: unknown) => {
    const { builtins, ...receipt } = storedReceipt.parse({ ...row as object, revocable: !!(row as { revocable: number }).revocable });
    return { receipt, builtins: z.array(z.string()).parse(JSON.parse(builtins)) };
  };
  const withPolicy = (paths: PathContext, strict = false): PolicyContext => ({ ...paths, policy: readPolicy(strict), rules: activeRules(), now: now() });

  /** The dial. Choosing hands-off starts a lease on top of the saved mode; the other two end any lease. */
  function setMode(input: SetModeInput): PolicyState {
    const next = setModeInput.parse(input);
    db.transaction(() => {
      const policy = readPolicy();
      if (next.mode !== "hands-off-bounded") return savePolicy({ ...policy, baseMode: next.mode, lease: null });
      const { durationMs, threadIds } = next.lease;
      savePolicy({ ...policy, lease: { id: `lease_${randomUUID()}`, expiresAt: now() + durationMs, threadIds } });
    })();
    onChange?.();
    return readPolicy();
  }

  function addRule(input: PolicyRuleInput): PolicyRule {
    const { ttlMs, ...rule } = policyRuleInput.parse(input);
    const at = now();
    const saved = policyRule.parse({ ...rule, id: `rule_${randomUUID()}`, createdAt: at, expiresAt: ttlMs === null ? null : at + ttlMs, revokedAt: null });
    sql.addRule.run(saved);
    onChange?.();
    return saved;
  }

  /** "Always allow" on a card: saves the exact yellow steps it showed. Red requests are refused. */
  function alwaysAllow(classification: Classification, scope: Pick<PolicyRuleInput, "threadId" | "ttlMs">): PolicyRule[] {
    if (classification.tier !== "yellow") throw new Error("Only a yellow request can be always allowed.");
    return db.transaction(() => classification.yellow.map(({ category, signature }) => addRule({ category, pattern: signature, ...scope })))();
  }

  function tighten(ids: readonly string[]) {
    const policy = readPolicy();
    savePolicy({ ...policy, tightened: { ...policy.tightened, ...Object.fromEntries(ids.map((id) => [id, now()])) } });
  }
  function withdraw(ruleId: string): boolean {
    if (isBuiltinRule(ruleId)) { tighten([ruleId]); return true; }
    const policy = readPolicy();
    if (policy.lease?.id === ruleId) { savePolicy({ ...policy, lease: null }); return true; }
    return sql.revokeRule.run(now(), ruleId).changes > 0;
  }
  /** Takes a saved rule or lease away, or makes a built-in rule ask first. */
  function revokeRule(ruleId: string): boolean {
    const revoked = db.transaction(() => withdraw(ruleId))();
    if (revoked) onChange?.();
    return revoked;
  }
  /** Lets a tightened built-in rule approve again. */
  function restoreRule(ruleId: BuiltinRuleId): void {
    db.transaction(() => {
      const policy = readPolicy();
      const { [ruleId]: _, ...tightened } = policy.tightened;
      savePolicy({ ...policy, tightened });
    })();
    onChange?.();
  }

  /**
   * One tap in the log: BB asks next time. It withdraws the permission; it
   * can't undo work that already ran, so the UI shouldn't promise that.
   */
  function revokeReceipt(receiptId: string): { status: "revoked" | "already_revoked" | "not_revocable" | "not_found" } {
    const status = db.transaction(() => {
      const row = sql.receipt.get(receiptId);
      if (!row) return "not_found" as const;
      const { receipt, builtins } = readReceipt(row);
      if (!receipt.revocable) return "not_revocable" as const;
      if (!sql.revokeReceipt.run(now(), receiptId).changes) return "already_revoked" as const;
      withdraw(receipt.ruleId);
      tighten(builtins);
      return "revoked" as const;
    })();
    if (status === "revoked") onChange?.();
    return { status };
  }

  /** Writes the receipt before anything is approved, so no approval can go unrecorded. Null if already handled. */
  function claim(requestId: string, threadId: string, providerId: string | null, decision: Classification): AutoApprovalReceipt | null {
    const { ruleId, category, tier, summary, yellow } = decision;
    if (!decision.autoApprove || !ruleId || !category) return null;
    const id = `receipt_${randomUUID()}`;
    return db.transaction(() => {
      if (sql.seen.get(requestId)) return null;
      sql.prune.run(now() - KEEP_RECEIPTS_MS);
      sql.addReceipt.run({
        id, requestId, timestamp: now(), threadId, providerId, tier, category, summary, ruleId,
        builtins: JSON.stringify([...new Set(yellow.map((unit) => unit.ruleId))]), revocable: tier === "green" ? 0 : 1,
      });
      return readReceipt(sql.receipt.get(id)).receipt;
    })();
  }

  /** Runs the one outside step, then marks the receipt. A failure is never retried: it may have gone through. */
  async function deliver(receipt: AutoApprovalReceipt, send: () => Promise<unknown>): Promise<HandledInteraction> {
    try {
      await send();
      sql.confirm.run(receipt.id);
      return { status: "approved", receipt: { ...receipt, outcome: "approved" } };
    } catch {
      warn?.(`Couldn't confirm automatic approval ${receipt.id}.`);
      return { status: "unconfirmed", receipt };
    } finally {
      onChange?.();
    }
  }

  async function handle(classify: (context: PolicyContext) => Classification, threadId: string, providerId: string | null, requestId: string, send: (decision: Classification) => Promise<unknown>): Promise<HandledInteraction> {
    let classification: Classification | null = null;
    let receipt: AutoApprovalReceipt | null;
    try {
      const paths = await getContext(threadId);
      // From here to the claim nothing waits, so a change to the dial can't slip in between.
      classification = classify(withPolicy(paths, true));
      if (!classification.autoApprove) return { status: "left-pending", classification, reason: classification.reason };
      receipt = claim(requestId, threadId, providerId, classification);
    } catch {
      warn?.("Couldn't check a request, so it was left for the user.");
      return { status: "left-pending", classification, reason: "It couldn't be checked." };
    }
    if (!receipt) return { status: "left-pending", classification, reason: "It was already handled." };
    const decision = classification;
    return deliver(receipt, () => send(decision));
  }

  /** Wire straight to `bb.events.on("interaction.pending", …)`. Never throws; anything uncertain stays pending. */
  async function handlePendingInteraction({ interaction }: { interaction: unknown }): Promise<HandledInteraction> {
    const parsed = approvalInteraction.safeParse(interaction);
    if (!parsed.success) return { status: "left-pending", classification: null, reason: "Only you can answer this." };
    const { id, threadId, providerId } = parsed.data;
    return handle((context) => classifyInteraction(parsed.data, context), threadId, providerId, `interaction:${id}`, () =>
      resolveInteraction({ threadId, interactionId: id, resolution: { decision: "allow_once", grantedPermissions: null } }));
  }

  /** The same gate for `bb team ask`. `send` delivers the recommended choice to the asking chat. */
  async function handleTeamAsk(ask: unknown, send: (answer: string) => Promise<unknown>): Promise<HandledInteraction> {
    const parsed = teamAsk.safeParse(ask);
    if (!parsed.success) return { status: "left-pending", classification: null, reason: "The question couldn't be read." };
    const { threadId, key } = parsed.data;
    return handle((context) => classifyTeamAsk(parsed.data, context), threadId, null, `ask:${JSON.stringify([threadId, key])}`, ({ answer }) => {
      if (answer === null) throw new Error("No recommended choice");
      return send(answer);
    });
  }

  return {
    setMode, addRule, alwaysAllow, revokeRule, restoreRule, revokeReceipt, handlePendingInteraction, handleTeamAsk,
    /** What the dial and the rules list show. `mode` is the one that applies to `threadId`. */
    getState: (threadId = "") => {
      const context = withPolicy({ workspaceRoot: null, homeDir: null });
      return { mode: effectiveMode(context, threadId), policy: context.policy, rules: [...context.rules] };
    },
    /** Newest first. */
    listReceipts: ({ limit = 100, offset = 0 }: { limit?: number; offset?: number } = {}) =>
      sql.receipts.all(Math.min(Math.max(1, limit), 200), Math.max(0, offset)).map((row) => readReceipt(row).receipt),
  };
}
export type AutonomyEngine = ReturnType<typeof createAutonomyEngine>;

// ---------------------------------------------------------------- BB wiring

/** Follows symlinks even when the last parts don't exist yet. Null for a link that leads nowhere. */
export function realPathOf(path: string): string | null {
  const missing: string[] = [];
  for (let at = path; ; at = posix.dirname(at)) {
    try { return posix.join(realpathSync(at), ...missing); } catch { /* look at the parent */ }
    try { lstatSync(at); return null; } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || at === "/") return null;
    }
    missing.unshift(posix.basename(at));
  }
}

/**
 * Everything `createAutonomyEngine` needs from BB. `protectedPaths` is required
 * so a live install folder can't be forgotten.
 */
export function bbAutonomyDeps(bb: BbPluginApi, options: {
  protectedPaths: () => readonly string[] | Promise<readonly string[]>;
  bbDataRoot?: string;
  disposableRoots?: (threadId: string) => readonly string[];
  onChange?: () => void;
}): AutonomyDeps {
  return {
    db: bb.storage.database(),
    resolveInteraction: (args) => bb.sdk.threads.interactions.resolve(args),
    onChange: options.onChange,
    warn: (message) => bb.log.warn(message),
    async getContext(threadId) {
      const thread = await bb.sdk.threads.get({ threadId });
      const [environment, config, protectedPaths] = await Promise.all([
        thread.environmentId ? bb.sdk.environments.get({ environmentId: thread.environmentId }) : null,
        bb.sdk.system.config(),
        options.protectedPaths(),
      ]);
      // Only the main machine shares this process's files and home folder. Elsewhere links
      // can't be followed, so every request that names a file is left for the user.
      const local = !!environment && environment.hostId === config.primaryHostId;
      const current = environment?.branchName ?? null;
      return {
        workspaceRoot: environment?.path ?? null,
        homeDir: local ? homedir() : null,
        protectedPaths,
        bbDataRoot: options.bbDataRoot,
        disposableRoots: options.disposableRoots?.(threadId) ?? [],
        branch: current ? { current, isDefault: current === environment?.defaultBranch || /^(main|master)$/.test(current) } : null,
        ...(local && { realPath: realPathOf }),
      };
    },
  };
}
