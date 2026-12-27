export type ResultFileKind = "pdf" | "image" | "markdown";
export type ResultArtifact =
  | { source: "workspace" | "storage"; path: string; label: string; kind: ResultFileKind }
  | { source: "web"; url: string; label: string; kind: ResultFileKind | "pr" };

const extensions = {
  pdf: /\.pdf$/i,
  image: /\.(?:png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i,
  markdown: /\.(?:md|markdown|mdown)$/i,
} as const;

const fileKind = (path: string): ResultFileKind | null =>
  (Object.keys(extensions) as ResultFileKind[]).find((kind) => extensions[kind].test(path)) ?? null;

const safeLabel = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 120);

export function pullRequestAddress(url: URL) {
  if (url.origin !== "https://github.com") return null;
  const match = /^\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:\/(?:files|commits|checks))?\/?$/.exec(url.pathname);
  return match ? { owner: match[1], repo: match[2], number: match[3] } : null;
}

export function webResult(raw: string, caption = ""): Extract<ResultArtifact, { source: "web" }> | null {
  if (raw.length > 2048 || /[\u0000-\u001f\u007f]/.test(raw)) return null;
  let url: URL;
  try { url = new URL(raw); }
  catch { return null; }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
  const pr = pullRequestAddress(url);
  const kind = pr ? "pr" : fileKind(url.pathname);
  if (!kind) return null;
  const label = safeLabel(caption) || (pr ? `${pr.repo} #${pr.number}` : url.pathname.split("/").at(-1)) || "Result";
  return { source: "web", url: url.href, kind, label };
}

function fileResult(raw: string, { threadId, workspace, storage, caption = "" }: {
  threadId: string;
  workspace: string | null;
  storage: boolean;
  caption?: string;
}): Extract<ResultArtifact, { path: string }> | null {
  if (!raw || raw.length > 2048) return null;
  let path: string;
  try {
    if (raw.startsWith("file:")) {
      const url = new URL(raw);
      if (url.host || url.search || url.hash) return null;
      path = decodeURIComponent(url.pathname);
    } else {
      path = decodeURIComponent(raw);
    }
  } catch { return null; }
  path = path.replaceAll("\\", "/").replace(/^\.\/+/, "").replace(/^\/(?=[A-Za-z]:\/)/, "");
  const stored = `/.bb/thread-storage/${threadId}/`;
  const storageIndex = path.indexOf(stored);
  let source: "workspace" | "storage" = storage ? "storage" : "workspace";
  if (storageIndex !== -1 && path.startsWith("/")) {
    source = "storage";
    path = path.slice(storageIndex + stored.length);
  } else {
    const root = workspace?.replaceAll("\\", "/").replace(/\/+$/, "");
    if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) {
      if (!root || !path.startsWith(`${root}/`)) return null;
      path = path.slice(root.length + 1);
    }
  }
  if (/[\u0000-\u001f\u007f:]/.test(path) || path.split("/").some((part) => part === "" || part === "." || part === "..")) return null;
  const kind = fileKind(path);
  if (!kind) return null;
  return { source, path, kind, label: safeLabel(caption) || path.split("/").at(-1) || "Result" };
}

export function resultArtifacts({ attributes, output, threadId, workspace }: {
  attributes: Readonly<Record<string, string>>;
  output: string;
  threadId: string;
  workspace: string | null;
}): ResultArtifact[] {
  const artifacts = new Map<string, ResultArtifact>();
  const add = (artifact: ResultArtifact | null) => {
    if (!artifact) return;
    const key = artifact.source === "web" ? artifact.url : `${artifact.source}:${artifact.path}`;
    if (!artifacts.has(key)) artifacts.set(key, artifact);
  };
  const file = (path: string, caption: string, storage = false) =>
    fileResult(path.trim(), { threadId, workspace, storage, caption });

  if (attributes.file) add(file(attributes.file, attributes.label ?? ""));
  if (attributes.storage) add(file(attributes.storage, attributes.label ?? "", true));
  if (attributes.url) add(webResult(attributes.url, attributes.label));

  const text = output.slice(0, 40000).replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm, "");
  for (const match of text.matchAll(/\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^\s)]+))\)/g)) {
    if (artifacts.size >= 6) break;
    const path = match[2] ?? match[3];
    add(webResult(path, match[1]) ?? file(path, match[1]));
  }
  for (const match of text.matchAll(/https?:\/\/[^\s<>`\])]+/g)) {
    if (artifacts.size >= 6) break;
    add(webResult(match[0].replace(/[.,;!?]+$/, "")));
  }
  return [...artifacts.values()];
}
