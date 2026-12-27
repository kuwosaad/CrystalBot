import { experimental_FilePreview as FilePreview, useSdk, type PluginFileOpenerProps, type ExperimentalLiveFileTarget } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";

type Site = { target: ExperimentalLiveFileTarget; hostId: string; rootPath: string; files: Set<string>; entry: string };
type Sdk = ReturnType<typeof useSdk>;
const html = /\.html?$/i;
const sources = "https: data: blob:";
const policy = [
  "default-src 'none'", "base-uri 'none'", `style-src ${sources} 'unsafe-inline'`, `script-src ${sources} 'unsafe-inline'`,
  ...["img", "font", "media", "frame", "connect"].map(kind => `${kind}-src ${sources}`),
].join("; ");

async function locate(sdk: Sdk, { source, path }: PluginFileOpenerProps): Promise<Site | null> {
  if (!(await sdk.experimental_access.session()).requireSignIn) return null;
  const { environmentId, threadId, kind } = source;
  let target: ExperimentalLiveFileTarget, base: string, hostId: string;
  if (kind === "thread-storage" && threadId) {
    const storage = await sdk.threads.storageLocation({threadId});
    if (!storage.hostId || !storage.storageRootPath) return null;
    base = storage.storageRootPath;
    hostId = storage.hostId;
    target = { kind, threadId, path };
  } else if (environmentId) {
    const env = await sdk.environments.get({environmentId});
    if (!env.path || !env.hostId) return null;
    base = env.path;
    hostId = env.hostId;
    target = kind === "host" ? { kind, hostId, path } : { kind: "workspace", environmentId, path };
    if (kind === "host") path = path.startsWith(base + "/") ? path.slice(base.length + 1) : "";
  } else return null;
  // BB skips symlinks while listing. Start at the workspace so a linked ancestor can't redefine the site.
  const prefix = path.slice(0, path.lastIndexOf("/") + 1);
  const entry = path.slice(prefix.length);
  const listing = await sdk.files.list({ hostId, path: base, includeHidden: false, limit: 10_000 });
  const files = new Set(listing.files.filter(f => f.path.startsWith(prefix) && !/(^|\/)\.|\\/.test(f.path))
    .map(f => f.path.slice(prefix.length)));
  return files.has(entry) ? { target, hostId, rootPath: (base + "/" + prefix).slice(0, -1), files, entry } : null;
}

async function assemble(sdk: Sdk, site: Site, page: string, content: string) {
  const { hostId, rootPath, files } = site;
  const cache = new Map<string, ReturnType<Sdk["files"]["read"]>>();
  function read(file: string) {
    if (!cache.has(file)) cache.set(file, sdk.files.read({ hostId, rootPath, path: rootPath + "/" + file }));
    return cache.get(file)!;
  }
  const local = (value: string, from = page) => {
    try {
      const base = "https://site.invalid/";
      const url = new URL(value, base + from);
      const file = decodeURIComponent(url.pathname.slice(1));
      if (url.href.startsWith(base) && files.has(file)) return file;
    } catch { /* malformed reference */ }
    return "";
  };
  const css = async (text: string, from: string, parents: string[] = []) => {
    const chain = [...parents, from];
    text = text.replace(/@import\s+(["'])([^"']+)\1/gi, '@import url("$2")');
    const parts = text.split(/url\(\s*["']?([^"'()]+?)["']?\s*\)/gi);
    return (await Promise.all(parts.map(async (part, i) => i % 2 ? `url("${await asset(part, from, chain)}")` : part))).join("");
  };
  async function asset(value: string, from = page, parents: string[] = []): Promise<string> {
    const file = local(value, from);
    if (!/\.(css|m?js|svg|png|jpe?g|gif|webp|avif|ico|mp4|m4v|webm|mov|ogv|mp3|m4a|aac|ogg|oga|wav|flac|opus|woff2?|[ot]tf)$/i.test(file)) return value;
    if (parents.includes(file)) return "data:text/css,";
    const result = await read(file).catch(() => null);
    if (!result) return value;
    const { mimeType, content, contentEncoding } = result;
    if (contentEncoding === "base64") return `data:${mimeType};base64,${ content }`;
    return `data:${mimeType},${encodeURIComponent(mimeType === "text/css" ? await css(content, file, parents) : content)}`;
  }
  const doc = document.implementation.createHTMLDocument();
  doc.documentElement.innerHTML = page === site.entry ? content : (await read(page)).content;
  await Promise.all(Array.from(doc.querySelectorAll("link[href], [src], [srcset], style, [style], a[href]"), async el => {
    const style = el.getAttribute("style"), sources = el.getAttribute("srcset");
    if (style) el.setAttribute("style", await css(style, page));
    if (sources && !sources.includes("data:")) {
      const candidates = sources.split(",").map(s => s.trim().split(/\s+/));
      el.setAttribute("srcset", (await Promise.all(candidates.map(async ([url, ...size]) => [await asset(url), ...size].join(" ")))).join(", "));
    }
    if (el.localName === "style") el.textContent = await css(el.textContent ?? "", page);
    else if (el.localName === "a") {
      const href = el.getAttribute("href") ?? "";
      const sitePage = local(href);
      if (href && !href.startsWith("#") && html.test(sitePage)) {
        el.setAttribute("onclick", `parent.postMessage(${JSON.stringify({ sitePage })}, "*");return false`);
      }
    } else if (el.localName === "link" || el.hasAttribute("src")) {
      const key = el.localName === "link" ? "href" : "src";
      el.setAttribute(key, await asset(el.getAttribute(key)!));
    }
  }));
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}">${doc.documentElement.outerHTML}`;
}
function Page({ site, content }: { site: Site; content: string }) {
  const sdk = useSdk();
  const frame = useRef<HTMLIFrameElement>(null);
  const [page, setPage] = useState(site.entry);
  const [src, setSrc] = useState("");
  useEffect(() => {
    let active = true;
    void assemble(sdk, site, page, content).catch(() => "Couldn’t open this page.").then(value => { if (active) setSrc(value); });
    function navigate(e: MessageEvent) {
      const file = e.data?.sitePage;
      if (e.source === frame.current?.contentWindow && site.files.has(file) && html.test(file)) setPage(file);
    }
    window.addEventListener("message", navigate);
    return () => { active = false; window.removeEventListener("message", navigate); };
  }, [sdk, site, page, content]);
  return <iframe ref={frame} title={page} className="size-full border-0" sandbox="allow-scripts" srcDoc={src} />;
}

export function SitePreview(props: PluginFileOpenerProps) {
  const sdk = useSdk();
  const [site, setSite] = useState<Site | null>();
  const { path, source, Original } = props;
  useEffect(() => {
    let active = true;
    void locate(sdk, props).catch(() => null).then(value => { if (active) setSite(value); });
    return () => { active = false; };
  }, [sdk, path, source.environmentId, source.threadId, source.kind]);
  return site === undefined ? null : !site ? <Original /> :
    <FilePreview target={site.target} renderPreview={({ content }) => <Page site={site} content={ content }/>}/>;
}
