import { posix } from "node:path";
import type { AutonomyTier, BuiltinRuleId, DecisionCategory, RedCategory, RuleCategory } from "./autonomy-policy-contract";

/**
 * Sorts a shell command into green, yellow or red without running anything.
 *
 * This is an allow-list: every word of every chained command has to be
 * recognised, or the whole line is red. The red patterns at the bottom only
 * name *why* a refused command is red; they never decide that one is safe.
 */

export type PathContext = {
  /** The chat's workspace folder, or null when it isn't known. */
  workspaceRoot: string | null;
  homeDir: string | null;
  /** Extra scratch folders that belong to the bot. The system temp folders are always included. */
  disposableRoots?: readonly string[];
  /** Live install folders. Nothing in them is ever changed automatically. */
  protectedPaths?: readonly string[];
  /** BB settings and storage, distinct from actual plugin installs. */
  bbDataRoot?: string;
  /** The checked-out branch, when known. */
  branch?: { current: string | null; isDefault: boolean } | null;
  /** Follows symlinks on the machine that runs the command. Without it, deletes always ask. */
  realPath?: (path: string) => string | null;
};

/** One approvable step. `signature` is the exact text a saved rule can match. */
export type Unit = { tier: "green" | "yellow"; category: RuleCategory; ruleId: BuiltinRuleId; signature: string };
export type Assessment =
  | { tier: Exclude<AutonomyTier, "red">; units: Unit[] }
  | { tier: "red"; category: RedCategory | null; reason: string };

type Word = { text: string };
type Redirect = { op: "<" | ">" | ">>"; word: Word };
type Command = { words: Word[]; redirects: Redirect[]; next: string };
type Cwd = { kind: "unset" } | { kind: "at"; path: string } | { kind: "lost" };

class Refused extends Error {
  constructor(message: string, readonly category: RedCategory | null = null) { super(message); }
}
const refuse = (message: string, category: RedCategory | null = null): never => { throw new Refused(message, category); };

const MAX_COMMAND = 8000;

// ---------------------------------------------------------------- parsing

/** Splits a line into simple commands. Anything that could hide a second command is refused. */
export function parseShell(source: string): Command[] {
  if (source.length > MAX_COMMAND) refuse("The command is too long to check.");
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(source)) refuse("The command has hidden control characters.");
  const commands: Command[] = [];
  let command: Command = { words: [], redirects: [], next: "" };
  let word: Word | null = null;
  let quoted = false;
  let pending: Redirect["op"] | null = null;
  let i = 0;
  const open = () => (word ??= { text: "" });
  const endWord = () => {
    if (!word) return;
    if (pending) { command.redirects.push({ op: pending, word }); pending = null; }
    else command.words.push(word);
    word = null;
    quoted = false;
  };
  const endCommand = (next: string) => {
    endWord();
    if (pending) refuse("A redirect has no target.");
    command.next = next;
    if (command.words.length) commands.push(command);
    else if (command.redirects.length || (next !== "\n" && next !== "")) refuse("The command is incomplete.");
    command = { words: [], redirects: [], next: "" };
  };
  while (i < source.length) {
    const c = source[i];
    const rest = source.slice(i, i + 3);
    if (c === " " || c === "\t") { endWord(); i++; continue; }
    if (c === "\n") { endCommand("\n"); i++; continue; }
    if (c === "'") {
      const end = source.indexOf("'", i + 1);
      if (end < 0) refuse("A quote is never closed.");
      open().text += source.slice(i + 1, end);
      quoted = true;
      i = end + 1;
      continue;
    }
    if (c === '"') {
      open();
      quoted = true;
      i++;
      for (;;) {
        const d = source[i];
        if (d === undefined) refuse("A quote is never closed.");
        if (d === '"') { i++; break; }
        if (d === "`") refuse("It runs another command inside itself.");
        if (d === "$" && !/^\$(["\s|/.,)]|$)/.test(source.slice(i, i + 2))) {
          const home = /^\$(HOME\b|\{HOME\})/.exec(source.slice(i, i + 7));
          if (!home) refuse("It uses a value that can't be checked.");
          open().text += HOME_MARK;
          i += home![0].length;
          continue;
        }
        if (d === "\\" && /["\\$`\n]/.test(source[i + 1] ?? "")) {
          if (source[i + 1] !== "\n") open().text += source[i + 1];
          i += 2;
          continue;
        }
        open().text += d;
        i++;
      }
      continue;
    }
    if (c === "\\") {
      const next = source[i + 1];
      if (next === undefined) refuse("The command is incomplete.");
      if (next !== "\n") { open().text += next; quoted = true; }
      i += 2;
      continue;
    }
    if (c === "$") {
      const home = /^\$(HOME\b|\{HOME\})/.exec(source.slice(i, i + 7));
      if (!home) refuse("It uses a value that can't be checked.");
      open().text += HOME_MARK;
      i += home![0].length;
      continue;
    }
    if (c === "`") refuse("It runs another command inside itself.");
    if ("(){}".includes(c)) refuse("It uses shell grouping that can't be checked.");
    // A comment could hide a quote that swallows the next command.
    if (c === "#" && !word) refuse("It has a shell comment that can't be checked.");
    if (c === "~" && !word) {
      if (!/^~(\/|\s|$)/.test(source.slice(i, i + 2))) refuse("It uses a folder shortcut that can't be checked.");
      open().text += HOME_MARK;
      i++;
      continue;
    }
    if (c === "=" && !word) refuse("It uses a shell shortcut that can't be checked.");
    if (c === "<" || c === ">" || rest.startsWith("&>")) {
      if (word && !quoted && /^[12]$/.test((word as Word).text)) word = null;
      else endWord();
      if (pending) refuse("A redirect has no target.");
      const op = /^(&>>|&>|>>|>|<)/.exec(rest)![0];
      const after = source.slice(i + op.length);
      if (/^[<>(|!]/.test(after)) refuse("It uses a redirect that can't be checked.");
      if (after[0] === "&") {
        const duplicate = /^&[12](?=[\s;|&]|$)/.exec(after);
        if (!duplicate || op !== ">") refuse("It uses a redirect that can't be checked.");
        i += op.length + 2;
        continue;
      }
      pending = op === "<" ? "<" : op.endsWith(">>") ? ">>" : ">";
      i += op.length;
      continue;
    }
    if (c === "&" || c === "|" || c === ";") {
      const op = /^[&|;]+/.exec(source.slice(i))![0];
      if (!["&&", "||", "|", ";", "&"].includes(op)) refuse("It chains commands in a way that can't be checked.");
      const after = source[i + op.length];
      if (op === "|" && after === "&" || op === "&" && (after === "!" || after === ">")) refuse("It chains commands in a way that can't be checked.");
      endCommand(op);
      i += op.length;
      continue;
    }
    // The shell swaps a wildcard for real files, any of which could be a link to a key or a live
    // install. Those files can't be seen from here, so a wildcard is never approved.
    if (c === "*" || c === "?" || c === "[") refuse("It uses a wildcard that can't be checked.");
    open().text += c;
    i++;
  }
  const last = commands.length;
  endCommand("");
  if (commands.length === last && ["&&", "||", "|"].includes(commands[last - 1]?.next ?? "")) refuse("The command is incomplete.");
  if (!commands.length) refuse("There is no command to check.");
  return commands;
}

/** Stands in for the home folder until paths are resolved. Control characters are refused in the source, so it can't be forged. */
const HOME_MARK = "\u0001";
const show = (text: string) => {
  const plain = text.replaceAll(HOME_MARK, "~");
  return /^[\w@%+=:,./~^-]+$/.test(plain) ? plain : `'${plain.replaceAll("'", "'\\''")}'`;
};
const signatureOf = (words: readonly string[]) => words.map(show).join(" ");

// ---------------------------------------------------------------- paths

/** Source code. Notes, logs, data and config files can hold passwords, so they never get this pass. */
const CODE_EXTENSION = /\.(tsx?|jsx?|mjs|cjs|css|scss|html|py|go|rs|swift|java|kt|rb|c|h|cc|cpp|hpp|vue|svelte)$/i;
const SECRET_NAME = new RegExp([
  "^\\.env(\\.(?!example$|sample$|template$).*)?$", "^\\.envrc$", "^\\.(ssh|aws|gnupg|kube|docker|azure|netrc|npmrc|pypirc|pgpass|git-credentials|password-store)$",
  "^id_(rsa|dsa|ecdsa|ed25519)", "\\.(pem|key|p8|p12|pfx|jks|keystore|kdbx|keychain|keychain-db)$", "^keychains$", "^auth\\.json$", "^\\.?secrets?$",
  "^\\.?(bash|zsh|python|node_repl|psql|sqlite)_history$", "^(shadow|environ|cookies|login data|hosts\\.yml|bb\\.db.*)$",
].join("|"), "i");
const SECRET_WORD = /(^|[-_. ])(secrets?|credentials?|passwords?|passwd|tokens?|api[-_]?keys?|(signing|private|environment|access|token|master)[-_]key)([-_. ]|$)/i;

function secretPath(path: string): boolean {
  const parts = trim(path).split(/[/:]/);
  // Code folders are often called things like `token-counter`, so the loose words only count for the file itself.
  const last = parts.at(-1)!;
  return parts.some((part) => SECRET_NAME.test(part)) || (SECRET_WORD.test(last) && !CODE_EXTENSION.test(last));
}

/** Files that run code or change rules later, so editing them is not just an edit. */
const SENSITIVE_PART = /^(\.git|\.husky|\.claude|\.codex|\.gemini|\.agents|\.cursor|\.vscode|\.mcp\.json|\.(zsh|bash)(rc|env|_profile)|\.profile|launchagents|launchdaemons)$/i;

const trim = (path: string) => path.length > 1 ? path.replace(/\/+$/, "") : path;
const inside = (path: string, root: string) => path === root || path.startsWith(root === "/" ? "/" : `${root}/`);
const insideAnyCase = (path: string, root: string) => inside(path.toLowerCase(), root.toLowerCase());
/** Apps keep logins in hidden home folders and in Library. Only bb's shared work folders there are fair to read. */
const PRIVATE_HOME = /^\/(?:users|home)\/[^/]+\/(?:library|\.(?!bb\/(?:skills|thread-storage|runtime\/global-skills|plugins\/environment-personal-workspace\/host-data\/workspaces)(?:\/|$)))/i;
const SYSTEM_TEMP = /^(\/private)?(\/tmp|\/var\/folders\/[^/]+\/[^/]+\/T)(?=\/|$)/;

export class Places {
  readonly workspace: string | null;
  private readonly home: string | null;
  constructor(readonly context: PathContext) {
    const absolute = (path: string | null) => path && posix.isAbsolute(path) ? trim(posix.normalize(path)) : null;
    this.home = absolute(context.homeDir);
    const workspace = absolute(context.workspaceRoot);
    // A workspace that holds the whole home folder is no boundary at all.
    const unbounded = workspace !== null && (workspace === "/" || (this.home !== null && insideAnyCase(this.home, workspace)));
    this.workspace = unbounded ? null : workspace;
  }

  /** The absolute path, or null when the folder it is relative to isn't known. */
  resolve(raw: string, cwd: Cwd): string | null {
    if (raw.startsWith(HOME_MARK)) return this.home ? trim(posix.join(this.home, raw.slice(1))) : null;
    if (raw.includes(HOME_MARK)) refuse("It uses a path that can't be checked.");
    if (posix.isAbsolute(raw)) return trim(posix.normalize(raw));
    return cwd.kind === "at" ? trim(posix.join(cwd.path, raw)) : null;
  }

  /**
   * Where a path really leads. Every path check goes through here, so a chat whose
   * machine can't follow links (another host) gets no file approvals at all.
   */
  private real(path: string): string {
    if (!this.context.realPath) return refuse("Files on this machine can't be checked.");
    let real: string | null = null;
    try { real = this.context.realPath(path); } catch { /* refused below */ }
    return real ?? refuse("It uses a link that can't be followed.");
  }
  private variants(path: string): string[] {
    const real = this.real(path);
    return real !== path ? [path, real] : [path];
  }
  /** Inside the workspace both as written and where its links lead. */
  whollyInWorkspace(path: string): boolean {
    return this.variants(path).every((each) => this.inWorkspace(each));
  }
  inWorkspace(path: string): boolean {
    return !!this.workspace && this.variants(this.workspace).some((root) => inside(path, root));
  }
  /** Each live install folder as given and as its links lead, so both checks below compare like with like. */
  private protectedRoots(): string[] {
    const roots = [...(this.context.protectedPaths ?? [])];
    if (this.context.bbDataRoot) roots.push(this.context.bbDataRoot);
    return roots.flatMap((root) => this.variants(trim(posix.normalize(root))));
  }
  /** Inside a live install. */
  isProtected(path: string): boolean {
    const roots = this.protectedRoots();
    return this.variants(path).some((each) => roots.some((root) => insideAnyCase(each, root)));
  }
  /** Holds a live install, so deleting or replacing it would take the install too. */
  private holdsProtected(path: string): boolean {
    const roots = this.protectedRoots();
    return this.variants(path).some((each) => roots.some((root) => insideAnyCase(root, each)));
  }
  /** Strictly below a temp folder, never the temp folder itself. */
  private disposable(path: string): boolean {
    for (const root of this.context.disposableRoots ?? []) {
      const clean = trim(posix.normalize(root));
      const holds = [this.home, this.workspace].some((each) => each && insideAnyCase(each, clean));
      if (!posix.isAbsolute(clean) || clean === "/" || holds) continue;
      if (this.variants(clean).some((each) => path !== each && inside(path, each))) return true;
    }
    const temp = SYSTEM_TEMP.exec(path)?.[0];
    return !!temp && path.length > temp.length && !this.inWorkspace(path);
  }

  /** Some providers never report a folder. Their commands and file tools start in the workspace. */
  private place(raw: string, cwd: Cwd): string | null {
    const path = this.resolve(raw, cwd);
    if (path || cwd.kind !== "unset" || !this.workspace || raw.startsWith(HOME_MARK)) return path;
    return trim(posix.join(this.workspace, raw));
  }
  read(raw: string, cwd: Cwd): void {
    const path = this.place(raw, cwd);
    if (!path) return refuse("It reads a path that can't be checked.");
    const all = this.variants(path);
    // Judge each place the path really leads, so a link inside the workspace can't reach Library.
    if (all.some((each) => PRIVATE_HOME.test(each) && !this.inWorkspace(each))) refuse("It reads private app data.", "os-control");
    if ([raw, ...all].some(secretPath)) refuse("It reads a file that may hold secrets.", "os-control");
  }
  /** Reading everything under a folder: the folder mustn't hold the whole home folder. */
  readTree(raw: string, cwd: Cwd): void {
    this.read(raw, cwd);
    const path = this.place(raw, cwd)!;
    const home = this.home;
    if (this.variants(path).some((each) => each === "/" || /^\/Users$/i.test(each) || (home && insideAnyCase(home, each)))) {
      refuse("It searches the whole home folder.", "os-control");
    }
  }
  write(raw: string, cwd: Cwd, additive = false): void {
    if (raw.split("/").includes("..")) refuse("It writes to a path that can't be checked.");
    let path = this.resolve(raw, cwd);
    // Some providers never report a folder. Their commands start in the workspace,
    // which is good enough to add something but not to overwrite.
    if (!path && additive && cwd.kind === "unset" && this.workspace) path = posix.join(this.workspace, raw);
    if (!path) return refuse("It writes to a path that can't be checked.");
    for (const each of this.variants(path)) {
      if (this.isProtected(each) || this.holdsProtected(each)) refuse("It changes a live install.", "live-install");
      if (secretPath(each) || (each.split("/").some((part) => SENSITIVE_PART.test(part)) && !this.claimedByWorkspaceRoot(each))) {
        refuse("It changes settings, hooks or secrets.", "os-control");
      }
      if (!this.inWorkspace(each) && !this.disposable(each)) refuse("It writes outside the workspace.");
    }
  }
  /** A workspace can itself live under a folder such as `.claude`; only the part below it counts. */
  private claimedByWorkspaceRoot(path: string): boolean {
    const root = this.workspace && this.variants(this.workspace).find((each) => inside(path, each));
    return !!root && !path.slice(root.length).split("/").some((part) => SENSITIVE_PART.test(part));
  }
  remove(raw: string, cwd: Cwd): void {
    const no = (why: string): never => refuse(why, "destructive");
    if (raw.split("/").includes("..")) no("It deletes a path that can't be checked.");
    const path = this.resolve(raw, cwd);
    if (!path) return no("It deletes a path that can't be checked.");
    const real = this.real(path);
    for (const each of [path, real]) {
      if (this.isProtected(each) || this.holdsProtected(each)) refuse("It deletes part of a live install.", "live-install");
      if (this.workspace && this.variants(this.workspace).some((root) => insideAnyCase(root, each))) no("It deletes the workspace.");
      const packages = posix.basename(each) === "node_modules" && this.inWorkspace(each);
      if (!packages && !this.disposable(each)) no("It deletes files that aren't temporary.");
    }
  }
  worktreeTarget(raw: string, cwd: Cwd): void {
    if (!raw || raw === "-") refuse("It needs an exact worktree path.");
    const path = this.resolve(raw, cwd);
    if (!path || raw.split("/").includes("..")) return refuse("The worktree path can't be checked.");
    if (this.workspace && this.variants(this.workspace).some(root => insideAnyCase(root, path))) {
      refuse("The target contains the workspace.", "destructive");
    }
    const storage = this.home && posix.join(this.home, ".bb/thread-storage");
    if (storage && path.startsWith(storage + "/") && path.slice(storage.length + 1).includes("/")) {
      // Only the broad BB data guard is lifted. Actual plugin roots still apply inside storage.
      if (this.real(path) !== path) refuse("The worktree path follows a link.");
      new Places({ ...this.context, workspaceRoot: storage, bbDataRoot: undefined }).write(path, cwd);
      return;
    }
    this.write(raw, cwd);
  }

  /** Builds, tests and commits have to start from the workspace or a scratch copy. */
  /** `whole` is for builds and tests, which can reach every package below the folder they run in. */
  workFrom(cwd: Cwd, whole = false): void {
    if (cwd.kind === "lost") refuse("The folder it runs in can't be checked.");
    const path = cwd.kind === "at" ? cwd.path : this.workspace;
    if (!path) return refuse("The folder it runs in can't be checked.");
    for (const each of this.variants(path)) {
      if (this.isProtected(each) || whole && this.holdsProtected(each)) refuse("It runs in a live install.", "live-install");
      if (!this.inWorkspace(each) && !this.disposable(each)) refuse("It runs outside the workspace.");
    }
  }
}

// ---------------------------------------------------------------- commands

type Kind = { tier: Unit["tier"]; category: RuleCategory; ruleId: BuiltinRuleId };
const READ: Kind = { tier: "green", category: "read-only", ruleId: "builtin:read-only" };
const EDIT: Kind = { tier: "green", category: "local-edit", ruleId: "builtin:local-edit" };
const TEST: Kind = { tier: "green", category: "local-test", ruleId: "builtin:local-test" };
const COMMIT: Kind = { tier: "green", category: "local-commit", ruleId: "builtin:local-commit" };
const CLEANUP: Kind = { tier: "green", category: "temp-cleanup", ruleId: "builtin:temp-cleanup" };
const HANDOFF: Kind = { tier: "green", category: "reversible-choice", ruleId: "builtin:handoff" };
const PACKAGE: Kind = { tier: "yellow", category: "reversible-choice", ruleId: "builtin:package-install" };
const DEV_SERVER: Kind = { tier: "yellow", category: "reversible-choice", ruleId: "builtin:dev-server" };
const BRANCH: Kind = { tier: "yellow", category: "local-commit", ruleId: "builtin:branch-change" };
const COMMIT_ELSEWHERE: Kind = { tier: "yellow", category: "local-commit", ruleId: "builtin:commit-unknown-branch" };

type Spec = {
  /** Every flag that may appear, as a whole word. */
  flags?: RegExp;
  /** Flags whose next word is their value. */
  values?: RegExp;
};
/** `flags` keeps the last value of each flag; `all` keeps every one, for flags a tool reads more than once. */
type Args = { positional: string[]; flags: Map<string, string | null>; all: [string, string | null][] };

/** Reads arguments against a command's allowed flags. An unknown flag refuses the command. */
function args(words: readonly string[], spec: Spec): Args {
  const positional: string[] = [];
  const all: [string, string | null][] = [];
  const flags = { set: (name: string, value: string | null) => { all.push([name, value]); } };
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word === "--") { positional.push(...words.slice(i + 1)); break; }
    if (!/^-./.test(word)) { positional.push(word); continue; }
    if (spec.values?.test(word)) {
      const value = words[++i];
      if (value === undefined) refuse("The command is incomplete.");
      flags.set(word, value);
      continue;
    }
    const eq = word.startsWith("--") ? word.indexOf("=") : -1;
    const name = eq > 0 ? word.slice(0, eq) : word;
    if (eq > 0 && spec.values?.test(name)) { flags.set(name, word.slice(eq + 1)); continue; }
    if (!spec.flags?.test(word)) refuse(`It uses an option that isn't known to be safe (${show(word).slice(0, 40)}).`);
    flags.set(name, eq > 0 ? word.slice(eq + 1) : null);
  }
  return { positional, flags: new Map(all), all };
}

type Run = { places: Places; cwd: Cwd; branchMoved: boolean };
type Handler = (words: string[], run: Run) => Kind;

/** Prints files without changing anything: every positional is a path. */
const reader = (spec: Spec = {}): Handler => (words, { places, cwd }) => {
  const { positional } = args(words, spec);
  for (const path of positional) if (path !== "-") places.read(path, cwd);
  return READ;
};
/** Arguments are plain text, never files. */
const printer = (spec: Spec = {}): Handler => (words) => { args(words, spec); return READ; };

/**
 * A search through a folder opens every file in it, and no filter keeps out `.env.ts` or
 * `auth.json`. Those files can't be checked from here, so folder searches wait for the user.
 * Searching named files, and listing names with `rg --files`, still pass.
 */
const grep: Handler = (words, { places, cwd }) => {
  if (words.some((word) => word === "--recursive" || /^-[a-zA-Z]*[rR]/.test(word))) refuse("It searches a folder whose files can't all be checked.", "os-control");
  const { positional, flags } = args(words, {
    flags: /^(-[nilLcvwxEFoHhqsI]+|-[ABCm]\d+|--(color|colour)(=\w+)?|--(line-number|ignore-case|count|files-with-matches|word-regexp|invert-match|only-matching|no-messages))$/,
    values: /^(-[ABCme]|--(max-count|context|after-context|before-context|regexp))$/,
  });
  const roots = flags.has("-e") || flags.has("--regexp") ? positional : positional.slice(1);
  for (const root of roots) places.read(root, cwd);
  return READ;
};

const ripgrep: Handler = (words, { places, cwd }) => {
  if (!words.includes("--files")) refuse("It searches a folder whose files can't all be checked.", "os-control");
  const { positional } = args(words, {
    flags: /^(--files|--sort=path|--no-messages)$/,
    values: /^(-[gdM]|--(glob|max-depth|sort))$/,
  });
  for (const root of positional.length ? positional : ["."]) places.readTree(root, cwd);
  return READ;
};

const find: Handler = (words, { places, cwd }) => {
  const start = words.findIndex((word) => /^[-(!]/.test(word));
  const roots = start < 0 ? words : words.slice(0, start);
  for (const root of roots) places.read(root, cwd);
  // Only tests that print names. `-exec`, `-delete` and `-fprint` never match.
  for (let i = roots.length; i < words.length; i++) {
    if (/^-(name|iname|path|ipath|type|maxdepth|mindepth|size|mtime|mmin|newer|regex|iregex)$/.test(words[i])) { i++; continue; }
    if (!/^(\(|\)|!|-not|-o|-or|-a|-and|-print|-print0|-empty|-prune|-ls)$/.test(words[i])) refuse("It does more than look for files.");
  }
  return READ;
};

const sed: Handler = (words, { places, cwd }) => {
  // `sed` scripts can write files and run commands, so only `sed -n 10,20p file` passes.
  if (words[0] !== "-n" || !/^\d+(,(\d+|\$))?p$/.test(words[1] ?? "")) refuse("It can change files in a way that can't be checked.");
  for (const path of args(words.slice(2), {}).positional) places.read(path, cwd);
  return READ;
};

const jq: Handler = (words, { places, cwd }) => {
  const { positional } = args(words, { flags: /^(-[rcensSjaM]+|--(raw-output|compact-output|null-input|slurp|sort-keys|exit-status|tab))$/ });
  if (/\benv\b|\$ENV|\$__|\b(input|include|import|modulemeta|getpath)\b/.test(positional[0] ?? "")) refuse("It can read private settings.", "os-control");
  for (const path of positional.slice(1)) places.read(path, cwd);
  return READ;
};

const remove: Handler = (words, { places, cwd }) => {
  const { positional } = args(words, { flags: /^(-[rRfvd]+|--(recursive|force|verbose))$/ });
  if (!positional.length) refuse("It doesn't say what it deletes.", "destructive");
  for (const path of positional) places.remove(path, cwd);
  return CLEANUP;
};

const create: Handler = (words, { places, cwd }) => {
  const { positional } = args(words, { flags: /^(-[pv]+)$/ });
  if (!positional.length) refuse("The command is incomplete.");
  for (const path of positional) places.write(path, cwd, true);
  return EDIT;
};
const copy: Handler = (words, { places, cwd }) => {
  // Only single files. A folder copy brings everything inside it, hooks and settings included,
  // and those files can't be seen from here, so `-r`, `-R` and `-a` aren't allowed.
  const { positional } = args(words, { flags: /^-[pcnv]+$/ });
  if (positional.length < 2) refuse("The command is incomplete.");
  for (const path of positional.slice(0, -1)) {
    places.read(path, cwd);
    if (path.split("/").some((part) => SENSITIVE_PART.test(part))) refuse("It copies settings or hooks.", "os-control");
  }
  const target = positional.at(-1)!;
  // `cp a dir` writes `dir/a`. Without looking at the disk it may be either, so both must be safe.
  if (positional.length === 2 && !target.endsWith("/")) places.write(target, cwd);
  for (const source of positional.slice(0, -1)) {
    const name = posix.basename(source.replace(/\/+$/, ""));
    if (!name || name === "." || name === "..") refuse("It copies into a folder in a way that can't be checked.");
    places.write(`${target.replace(/\/+$/, "")}/${name}`, cwd);
  }
  return EDIT;
};

const GIT_READ = /^(status|diff|log|show|blame|ls-files|rev-parse|branch|describe|shortlog|merge-base|rev-list)$/;
const GIT_READ_SPEC: Spec = {
  flags: /^(-[abcpqrstvwz]+|-[UnM]\d+|-\d+|--(stat|shortstat|numstat|name-only|name-status|oneline|graph|decorate|all|cached|staged|short|porcelain|branch|patch|no-patch|no-color|color|no-ext-diff|no-renames|check|summary|word-diff|abbrev-ref|abbrev-commit|show-toplevel|show-current|is-inside-work-tree|verify|untracked-files|others|modified|exclude-standard|reverse|first-parent|merges|no-merges|list|count|tags|always|ignored|date|pretty|format|diff-filter)(=.*)?)$/,
  values: /^(-[nSGL]|--(since|until|after|before|author|grep|max-count|unified|contains|merged|no-merged))$/,
};
const BRANCH_NAME = /^[A-Za-z0-9][\w./-]*$/;

const git: Handler = (words, run) => {
  let rest = words;
  let cwd = run.cwd;
  for (;;) {
    if (rest[0] === "--no-pager") rest = rest.slice(1);
    else if (rest[0] === "-C" && rest[1]) {
      const path = run.places.resolve(rest[1], cwd);
      // An installed plugin can itself be under private ~/.bb/plugins. Permit only its
      // registered root as the Git directory. File arguments still go through read().
      const { homeDir, protectedPaths, realPath } = run.places.context;
      const plugin = path && homeDir && path.startsWith(posix.join(homeDir, ".bb/plugins/"))
        && protectedPaths?.includes(path) && realPath?.(path) === path && !secretPath(path);
      if (!plugin) run.places.read(rest[1], cwd);
      cwd = path ? { kind: "at", path } : { kind: "lost" };
      rest = rest.slice(2);
    } else break;
  }
  const [sub = "", ...tail] = rest;
  if (GIT_READ.test(sub)) {
    const { positional, flags } = args(tail, GIT_READ_SPEC);
    if (sub === "branch" && (positional.length || !(tail.length === 0 || flags.has("--show-current") || flags.has("--list") || /^-[avr]+$/.test(tail[0]) || flags.has("--all") || flags.has("--contains") || flags.has("--merged") || flags.has("--no-merged") || flags.has("--format")))) {
      refuse("It changes a branch.", "destructive");
    }
    for (const path of positional) run.places.read(path, cwd);
    return READ;
  }
  if (sub === "stash" && tail[0] === "list" && tail.length === 1) return READ;
  if (sub === "worktree") {
    const [action, ...options] = tail;
    if (action === "list") {
      if (args(options, { flags: /^(--porcelain|-z|-v|--verbose)$/ }).positional.length) refuse("Unexpected list argument.");
      return READ;
    }
    if (action === "prune") {
      if (options.some(word => !/^(-n|--dry-run|-v|--verbose)$/.test(word))) refuse("Unexpected prune argument.");
      return options.includes("-n") || options.includes("--dry-run") ? READ : CLEANUP;
    }
    // Even a clean detached worktree can contain ignored files and unreferenced commits.
    if (action === "remove") return refuse("It deletes a worktree.", "destructive");
    if (action === "add") {
      const { positional, flags } = args(options, {
        flags: /^(--detach|-d|--no-checkout|-q|--quiet)$/, values: /^-b$/,
      });
      const [target, ref] = positional;
      if (!target || positional.length > 2 || (ref && !BRANCH_NAME.test(ref))
        || (flags.has("-b") && !BRANCH_NAME.test(flags.get("-b") ?? ""))) refuse("Unexpected worktree arguments.");
      run.places.worktreeTarget(target, cwd);
      return EDIT;
    }
  }
  run.places.workFrom(cwd);
  if (sub === "add") {
    const { positional } = args(tail, { flags: /^(-[AuNv]+|--(all|update|intent-to-add))$/ });
    for (const path of positional) run.places.read(path, cwd);
    return COMMIT;
  }
  if (sub === "commit") {
    const { positional, flags } = args(tail, { flags: /^(-[aqv]+|--(all|quiet|allow-empty|signoff))$/, values: /^(-a?m|--message)$/ });
    if (![...flags.keys()].some((flag) => /^(-a?m|--message)$/.test(flag))) refuse("The commit has no message.");
    for (const path of positional) run.places.read(path, cwd);
    const { branch } = run.places.context;
    // The branch BB reports is the workspace repository's. A subfolder could be a different
    // repository on another branch, so only a commit at the workspace root itself counts.
    const here = cwd.kind === "unset" || cwd.kind === "at" && cwd.path === run.places.workspace;
    return branch?.current && !branch.isDefault && !run.branchMoved && here ? COMMIT : COMMIT_ELSEWHERE;
  }
  const name = sub === "switch" && /^(-c|--create)$/.test(tail[0] ?? "") || sub === "checkout" && tail[0] === "-b" ? tail.slice(1) : sub === "switch" ? tail : [];
  if (name.length >= 1 && name.length <= 2 && name.every((each) => BRANCH_NAME.test(each)) && (name.length === 1 || name !== tail)) {
    run.branchMoved = true;
    return BRANCH;
  }
  if (sub === "stash" && (tail.length === 0 || tail[0] === "push")) {
    args(tail.slice(1), { flags: /^(-[u]|--include-untracked)$/, values: /^(-m|--message)$/ });
    return BRANCH;
  }
  return refuse(/^(push|fetch|pull|clone|remote|ls-remote|submodule)$/.test(sub) ? "It talks to a remote." : "It can discard local work.",
    /^(push|fetch|pull|clone|remote|ls-remote|submodule)$/.test(sub) ? "external" : "destructive");
};

const TEST_TOOL = /^(vitest|jest|mocha|tsc|eslint|prettier|biome|pytest|ruff|mypy)$/;
/** Options shared by common test, build and lint tools. None of them can name a program to run. */
const TEST_SPEC: Spec = {
  flags: /^(-[vqxsib]+|--(run|coverage|no-coverage|silent|verbose|bail|runInBand|passWithNoTests|noEmit|skipLibCheck|strict|incremental|build|force|check|quiet|cache|no-cache|lf|ff|nocapture|release|lib|tests|all-targets|all-features|list|changed|ci|no-watch|no-color|color|debug|clean|minify|sourcemap)|--(watch|watchAll|pretty|color)=\w+|--bail=\d+|--max-warnings=\d+|--maxWorkers=[\d%]+|--timeout=\d+|--tb=\w+|-race|-short|-cover|-count=\d+|-timeout=\w+)$/,
  values: /^(-[tkpn]|-run|--(testNamePattern|project|reporter|environment|max-warnings|maxWorkers|timeout|testTimeout|hookTimeout|exclude|ext|format|package|target|mode|bail|shard|config))$/,
};
/**
 * Rewriting files (`--write`, `--fix`, snapshot updates, formatters) reaches every file under a
 * folder, settings and hooks included. Those can't all be checked from here, so it waits for the user.
 */
const REWRITES = /^(--(write|fix|fix-type|update|updateSnapshot|update-snapshots?|apply|apply-unsafe)(=.*)?|-[vqxsibwuU]*[wuU][vqxsibwuU]*|format|fmt)$/;
/** Only tsc's `-p` and `--project` name a path. Elsewhere they pick packages or projects by name, or load a pytest plugin, and where that leads can't be checked. */
function testArgs(words: readonly string[], { places, cwd }: Run, tool = ""): void {
  if (words.some((word) => REWRITES.test(word))) refuse("It rewrites files that can't all be checked.");
  const { positional, all } = args(words, TEST_SPEC);
  for (const [flag, value] of all) {
    if (/^(-p|--package|--project)$/.test(flag) && tool !== "tsc") refuse("It picks packages by name, which can't be checked.");
    if (value === null || /^(-t|-k|-run|--testNamePattern)$/.test(flag)) continue;
    if (/^(--reporter|--environment|--target|--mode|--format)$/.test(flag) && !/^[\w-]+$/.test(value)) refuse("It loads code that can't be checked.");
    // Jest takes inline JSON here, which can name any file to run.
    if (flag === "--config" && !/^[\w./@-]+$/.test(value)) refuse("It loads code that can't be checked.");
    positional.push(value);
  }
  for (const path of positional) {
    places.read(path, cwd);
    const at = places.resolve(path, cwd.kind === "unset" && places.workspace ? { kind: "at", path: places.workspace } : cwd);
    if (at && places.isProtected(at)) refuse("It changes a live install.", "live-install");
    if (/^[/\u0001]/.test(path) || path.split("/").includes("..")) {
      const full = places.resolve(path, cwd);
      if (!full) refuse("It uses a path that can't be checked.");
      places.workFrom({ kind: "at", path: full! }, true);
    }
  }
}

const SCRIPT_END = "([:_-](unit|integration|ci|ts|js|types|type|css|all|client|server|web|app|fast|only|file|files|coverage|run|src))*";
const CHECK_SCRIPT = new RegExp(`^(test|tests|check|checks|lint|typecheck|type-check|types|tsc|build|coverage|verify|compile)${SCRIPT_END}$`);
const SERVER_SCRIPT = /^(dev|start|serve|preview|storybook)(:(client|server|web|app))?$/;
const PACKAGE_NAME = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(@[\w.^~<>=*-]+)?$/i;

const PACKAGE_SELECTOR = /^(-w|-ws|-r|-F|-C|--(workspaces?|filter|recursive|include-workspace-root|prefix|dir|cwd|global|location)(=.*)?|--filter-prod(=.*)?|-g)$/;
const packageManager = (tool: "npm" | "pnpm" | "yarn" | "bun"): Handler => (words, run) => {
  // These run the script in other packages, any of which could be a live install, and where
  // they lead can't be resolved from here. pnpm reads them anywhere before `--`.
  const end = words.indexOf("--");
  if ((end < 0 ? words : words.slice(0, end)).some((word) => PACKAGE_SELECTOR.test(word))) refuse("It runs in other packages that can't be checked.");
  let rest = words;
  while (/^(-s|--silent|--if-present)$/.test(rest[0] ?? "")) rest = rest.slice(1);
  const [sub = "", ...tail] = rest;
  if (/^(--version|-v)$/.test(sub) && !tail.length) return READ;
  if (tool === "npm" && /^(ls|list)$/.test(sub)) { args(tail, { flags: /^(-g|--depth=\d+|--all|--json)$/ }); return READ; }
  run.places.workFrom(run.cwd, true);
  if (/^(install|i|ci|add)$/.test(sub)) {
    const { positional } = args(tail, { flags: /^(-[DESPO]|--(save|save-dev|save-exact|dev|exact|no-audit|no-fund|ignore-scripts|legacy-peer-deps|frozen-lockfile|prefer-offline|offline|silent))$/ });
    for (const name of positional) if (!PACKAGE_NAME.test(name) || /\.(tgz|tar|gz|zip)$/i.test(name)) refuse("It installs from somewhere that can't be checked.", "external");
    return PACKAGE;
  }
  if (sub === "exec" && tool === "pnpm" || tool === "yarn" && TEST_TOOL.test(sub)) return testTool(sub === "exec" ? tail : rest, run);
  const named = /^(run|run-script)$/.test(sub);
  const script = named ? tail[0] ?? "" : sub === "t" ? "test" : sub;
  // npm, and bun with its own subcommands, only run other scripts through `run`.
  if (!named && !(script === "test" || script === "start" && tool === "npm" || tool === "pnpm" || tool === "yarn")) refuse("That command isn't known to be safe.");
  const extra = named ? tail.slice(1) : tail;
  // Before `--`, npm reads options as its own settings, and some of those name a program.
  const split = extra.indexOf("--");
  const own = split < 0 ? extra : extra.slice(0, split);
  if (tool === "npm" && own.some((word) => word.startsWith("-") && !/^(-s|--silent|--if-present)$/.test(word))) refuse("It changes how npm runs the script.");
  const passed = extra.filter((word, i) => i !== split && !(tool === "npm" && i < (split < 0 ? Infinity : split) && word.startsWith("-")));
  if (CHECK_SCRIPT.test(script)) { testArgs(passed, run); return TEST; }
  if (SERVER_SCRIPT.test(script)) {
    const { all, positional } = args(passed, { flags: /^--(strictPort|open=false)$/, values: /^(-p|--port)$/ });
    if (positional.length || all.map(([, value]) => value).some((value) => value !== null && !/^(\d+|false)$/.test(value))) refuse("It starts a server in a way that can't be checked.");
    return DEV_SERVER;
  }
  return refuse("That script isn't known to be safe.");
};

const testTool = (words: readonly string[], run: Run): Kind => {
  const [tool = "", ...rest] = words;
  if (!TEST_TOOL.test(tool)) refuse("That tool isn't known to be safe.");
  run.places.workFrom(run.cwd, true);
  // Subcommands such as `vitest run` and `ruff check` read as plain words.
  testArgs(rest, run, tool);
  return TEST;
};
const npx: Handler = (words, run) => testTool(words[0] === "--no-install" ? words.slice(1) : words, run);
const python: Handler = (words, run) => {
  if (words.length === 1 && /^(--version|-V)$/.test(words[0])) return READ;
  if (words[0] !== "-m" || !/^(pytest|mypy|ruff)$/.test(words[1] ?? "")) refuse("It runs code that can't be checked.");
  return testTool(words.slice(1), run);
};
const toolchain = (subcommands: RegExp): Handler => (words, run) => {
  if (!subcommands.test(words[0] ?? "")) refuse("That command isn't known to be safe.");
  run.places.workFrom(run.cwd, true);
  const own = words.slice(1);
  // `make test SHELL=…` swaps the program make uses.
  if (own.some((word) => !word.startsWith("-") && word.includes("="))) refuse("It changes how the build runs.");
  testArgs(own.filter((word) => word !== "--"), run);
  return TEST;
};

const THREAD_ID = /^thr_[a-z0-9]+$/i;
const bb: Handler = (words, run) => {
  const [area = "", sub = "", ...tail] = words;
  const json = /^--(json|help)$/;
  if (/^(status|guide)$/.test(area)) { args(words.slice(1), { flags: json }); return READ; }
  if (area === "thread" && /^(list|show|get|log|output|status|context|wait|count)$/.test(sub)
    || area === "plugin" && /^(list|source|outdated)$/.test(sub)
    || area === "team" && /^(list|show|where|settings|open-work|batches|card|peek)$/.test(sub)) {
    args(tail, { flags: json, values: /^--(limit|status|timeout|role|query|group|cursor)$/ });
    return READ;
  }
  if (area === "team" && /^(verification|review)$/.test(sub) && tail[0] === "status" || area === "team" && sub === "learn" && tail[0] === "show") {
    args(tail.slice(1), { flags: json });
    return READ;
  }
  if (sub === "tell" && /^(thread|team)$/.test(area) || area === "thread" && sub === "message") {
    const { positional } = args(tail, { flags: /^--(json|same-task|compact-first)$/, values: /^--prompt$/ });
    if (!THREAD_ID.test(positional[0] ?? "") || positional.length > 2) refuse("The message has no clear recipient.");
    return HANDOFF;
  }
  if (area === "plugin" && sub === "build") {
    run.places.workFrom(run.cwd, true);
    if (tail.length > 1) refuse("The command is incomplete.");
    testArgs(tail, run);
    return TEST;
  }
  return refuse("That bb command needs the user.", area === "plugin" ? "live-install" : null);
};

const NOTHING = /^$/;
const COMMANDS: Record<string, Handler> = {
  ls: reader({ flags: /^-[aAlhrRtSs1dFGgnoTiupC]+$/ }),
  cat: reader({ flags: /^-[nbsevtAET]+$/ }),
  head: reader({ flags: /^(-\d+|-[nc]\d+|-[qv])$/, values: /^-[nc]$/ }),
  tail: reader({ flags: /^(-\d+|-[nc]\+?\d+|-[qvr])$/, values: /^-[nc]$/ }),
  wc: reader({ flags: /^-[lwcmL]+$/ }),
  nl: reader({ flags: /^-ba$/ }),
  stat: reader({ flags: /^-[xlLns]+$/, values: /^-[fc]$/ }),
  file: reader({ flags: /^-[bIi]+$/ }),
  du: reader({ flags: /^(-[hskmacx]+|-d\d+)$/, values: /^-d$/ }),
  df: reader({ flags: /^-[hkmil]+$/ }),
  tree: reader({ flags: /^-[adfhL]+$/, values: /^-[LIP]$/ }),
  diff: reader({ flags: /^(-[uqNwbBiy]+|-U\d+|--(stat|brief|unified|color=never))$/ }),
  cmp: reader({ flags: /^-[sl]+$/ }),
  shasum: reader({ flags: /^-[bc]?$/, values: /^-a$/ }),
  md5: reader({ flags: /^-[qr]$/ }),
  basename: reader(), dirname: reader(), realpath: reader(), readlink: reader({ flags: /^-f$/ }),
  test: reader({ flags: /^-[a-zA-Z]{1,2}$/ }),
  sort: reader({ flags: /^(-[nrufbdghiMVs]+|-k[\d.,nr]+)$/, values: /^-[kt]$/ }),
  uniq: (words, run) => {
    // A second file name is where `uniq` writes its output.
    if (args(words, { flags: /^-[cdui]+$/ }).positional.length > 1) refuse("It writes over a file.");
    return reader({ flags: /^-[cdui]+$/ })(words, run);
  },
  cut: reader({ flags: /^-([dfcb].+|s)$/, values: /^-[dfcb]$/ }),
  tr: printer({ flags: /^-[cdsC]+$/ }),
  echo: printer({ flags: /^-/ }),
  printf: printer({ flags: NOTHING }),
  pwd: printer({ flags: /^-[LP]$/ }),
  true: printer(), false: printer(),
  which: printer({ flags: /^-a$/ }),
  uname: printer({ flags: /^-[amnrs]+$/ }),
  date: (words) => words.every((word) => /^(\+.*|-u)$/s.test(word)) ? READ : refuse("It can change the clock.", "os-control"),
  sleep: (words) => words.length === 1 && /^\d{1,4}(\.\d+)?$/.test(words[0]) ? READ : refuse("The command is incomplete."),
  grep, egrep: grep, fgrep: grep, rg: ripgrep, find, sed, jq,
  rm: remove, mkdir: create, touch: create, cp: copy,
  git, bb,
  npm: packageManager("npm"), pnpm: packageManager("pnpm"), yarn: packageManager("yarn"), bun: packageManager("bun"),
  npx, python, python3: python,
  ...Object.fromEntries(["vitest", "jest", "mocha", "tsc", "eslint", "prettier", "biome", "pytest", "ruff", "mypy"].map((tool) => [tool, ((words, run) => testTool([tool, ...words], run)) satisfies Handler])),
  cargo: toolchain(/^(test|build|check|clippy)$/),
  go: toolchain(/^(test|build|vet)$/),
  swift: toolchain(/^(test|build)$/),
  make: toolchain(/^(test|build|check|lint)$/),
};

/** A program named by its full path counts only when it is directly inside a system folder, with nothing like `..` in between. */
const SYSTEM_BIN = /^(?:\/usr\/bin|\/bin|\/opt\/homebrew\/bin|\/usr\/local\/bin)\/[A-Za-z0-9_-]+$/;
const SHELL = /^(?:\/bin\/|\/usr\/bin\/)?(?:bash|zsh|sh)$/;
const HARMLESS_SETTING = /^(CI|NO_COLOR|FORCE_COLOR|NODE_ENV|TZ|LC_ALL|LANG)=[\w./-]*$/;

function commandName(raw: string, { places, cwd }: Run): string {
  if (SYSTEM_BIN.test(raw)) return posix.basename(raw);
  if (/^(\.\/)?node_modules\/\.bin\/[A-Za-z0-9_-]+$/.test(raw)) {
    const path = places.resolve(raw, cwd) ?? (cwd.kind === "unset" && places.workspace ? posix.join(places.workspace, raw) : null);
    // Only the workspace's own packages: a copy in a temp folder could be anything.
    if (!path || !places.whollyInWorkspace(path)) refuse("It runs a program that can't be checked.");
    places.workFrom({ kind: "at", path: path! });
    return posix.basename(raw);
  }
  if (raw.includes("/")) refuse("It runs a program that can't be checked.");
  return raw;
}

function assessCommand(command: Command, run: Run): Unit {
  let words = command.words.map(({ text }) => text);
  while (HARMLESS_SETTING.test(words[0] ?? "")) words = words.slice(1);
  if (words[0] === "timeout" && /^\d{1,5}[smh]?$/.test(words[1] ?? "")) words = words.slice(2);
  if (!words.length) refuse("The command is incomplete.");
  const name = commandName(words[0], run);
  const handler = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!handler) return refuse("That command isn't known to be safe.");
  let kind = handler(words.slice(1), run);
  for (const { op, word } of command.redirects) {
    if (op === "<") run.places.read(word.text, run.cwd);
    else if (word.text !== "/dev/null") {
      run.places.write(word.text, run.cwd);
      if (kind === READ) kind = EDIT;
    }
  }
  const redirects = command.redirects.flatMap(({ op, word }) => [op, word.text]);
  return { ...kind, signature: signatureOf([...command.words.map(({ text }) => text), ...redirects]) };
}

function assessLine(source: string, run: Run, depth: number): Unit[] {
  const commands = parseShell(source);
  const [first] = commands;
  // Codex wraps everything as `/bin/zsh -lc '…'`, so look inside.
  if (commands.length === 1 && SHELL.test(first.words[0].text) && first.words.length === 3 && /^-l?c$/.test(first.words[1].text)
    && !first.redirects.length && depth < 2) {
    if (first.words[2].text.includes(HOME_MARK)) refuse("It uses a value that can't be checked.");
    return assessLine(first.words[2].text, run, depth + 1);
  }
  const units: Unit[] = [];
  let moved = false;
  for (const [index, command] of commands.entries()) {
    if (command.words[0].text === "cd") {
      // In a pipe, or after `||`, the move may not happen for what follows.
      const uncertain = command.next === "|" || ["|", "||"].includes(commands[index - 1]?.next ?? "") || command.next === "&";
      if (command.words.length !== 2 || command.words[1].text.startsWith("-") || command.redirects.length) refuse("It moves to a folder that can't be checked.");
      const path = uncertain ? null : run.places.resolve(command.words[1].text, run.cwd);
      run.cwd = path ? { kind: "at", path } : { kind: "lost" };
      moved = true;
      units.push({ ...READ, signature: signatureOf(command.words.map(({ text }) => text)) });
    } else units.push(assessCommand(command, run));
    // After anything but `&&`, the `cd` may have failed and left it somewhere else.
    if (moved && command.next !== "&&" && command.next !== "|") run.cwd = { kind: "lost" };
  }
  return units;
}

// ---------------------------------------------------------------- naming the red line

const RED_PATTERNS: readonly (readonly [RedCategory, RegExp])[] = [
  ["spending", /\b(stripe|paypal|razorpay|checkout\.|billing|payments?|purchase|subscribe|buy-credits)\b/i],
  ["external", /\bgit\b[^;&|\n]*\b(push|send-email)\b|\b(gh|curl|wget|ssh|scp|sftp|rsync|nc|telnet|sendmail|mail|vercel|netlify|wrangler|flyctl|heroku|aws|gcloud)\b|\b(npm|pnpm|yarn|bun|cargo)\s+publish\b|\bdocker\s+push\b/i],
  ["destructive", /\b(rm|rmdir|unlink|shred|dd|mkfs\w*|truncate|diskutil)\b|\bgit\b[^;&|\n]*\b(reset|clean|restore|checkout|rebase|filter-branch|reflog)\b|\bgit\b[^;&|\n]*\b(branch|tag|stash)\b[^;&|\n]*(-d|-D|--delete|drop|clear)\b|\bdrop\s+(table|database|schema)\b|\bdelete\s+from\b|-delete\b|\bbb\s+(thread\s+(delete|archive)|team\s+role\s+delete|plugin\s+(remove|uninstall|prune))\b/i],
  ["os-control", /\b(cua_repl|osascript|screencapture|cliclick|tccutil|sudo|su|security|defaults|open|launchctl|printenv|env|ssh-add|passwd|chmod|chown|login|adb)\b/i],
  ["live-install", /\bbb\s+plugin\s+(install|reload|update|enable|disable|dev|config|run|safe-mode)\b|\bbrew\s+(install|upgrade|uninstall)\b|\bnpm\b[^;&|\n]*\s(-g|--global)\b|\bdeploy\b/i],
];
export function redCategoryOf(source: string): RedCategory | null {
  // Quotes and backslashes can split a word without changing what runs.
  const plain = source.replace(/["'\\]/g, "");
  return RED_PATTERNS.find(([, pattern]) => pattern.test(source) || pattern.test(plain))?.[0] ?? null;
}

export function assessShell(source: string, cwd: string | null, context: PathContext): Assessment {
  try {
    const places = new Places(context);
    if (cwd !== null && !posix.isAbsolute(cwd)) refuse("The folder it runs in can't be checked.");
    const run: Run = { places, cwd: cwd === null ? { kind: "unset" } : { kind: "at", path: trim(posix.normalize(cwd)) }, branchMoved: false };
    const units = assessLine(source, run, 0);
    return { tier: units.some(({ tier }) => tier === "yellow") ? "yellow" : "green", units };
  } catch (error) {
    const known = error instanceof Refused ? error : null;
    return {
      tier: "red",
      category: known?.category ?? redCategoryOf(source),
      reason: known?.message ?? "It couldn't be checked.",
    };
  }
}

/** The same path rules for tools that name one file instead of a command. */
export function assessPath(use: "read" | "write", path: string, context: PathContext): Assessment {
  try {
    if (path !== path.trim() || !path || /[\u0000-\u001f]/.test(path)) refuse("The file can't be checked.");
    const places = new Places(context);
    const text = path.replace(/^~(?=\/|$)/, HOME_MARK);
    if (use === "read") places.read(text, { kind: "unset" });
    else places.write(text, { kind: "unset" });
    return { tier: "green", units: [{ ...(use === "write" ? EDIT : READ), signature: `${use} ${show(text)}` }] };
  } catch (error) {
    const known = error instanceof Refused ? error : null;
    return { tier: "red", category: known?.category ?? null, reason: known?.message ?? "The file can't be checked." };
  }
}
