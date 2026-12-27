import { defineRpcContract } from "@get-bb/plugin-sdk";
import {
  Markdown,
  experimental_Icon as Icon,
  experimental_useAppPanel as useAppPanel,
  experimental_useRpcKeyedQuery as useRpcKeyedQuery,
  useBbNavigate,
  type ExperimentalThreadActionTabProps,
  type PluginAppBuilder,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import { z } from "zod";
import { usePanelEnterMotion } from "../appearance/motion";
import { pullRequestAddress, resultArtifacts, webResult } from "./result-artifacts";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { teamContract } from "../team/team";
import { fetchBoundedChunks } from "../interface/ui-shared";

const RESULT_TAB = { id: "result-preview", context: { kind: "thread" }, availability: "action" } as const;
const resultParams = z.object({
  url: z.string().max(2048),
  label: z.string().max(120),
  environmentId: z.string().nullable(),
}).strict();
const githubPrStatus = defineRpcContract({
  pullRequests: {
    input: z.object({ keys: z.array(z.string()) }),
    output: z.record(z.string(), z.object({
      outcome: z.string(),
      pullRequest: z.object({ number: z.number(), url: z.string(), title: z.string(), state: z.string() }).optional(),
    })),
  },
});
const publicPullRequest = z.object({
  title: z.string(),
  state: z.enum(["open", "closed"]),
  body: z.string().nullable(),
  draft: z.boolean().optional(),
  merged: z.boolean().optional(),
});

const kindNames = { pdf: "PDF", image: "Image", markdown: "Report", pr: "Pull request" } as const;
const kindIcons = { pdf: "FileText", image: "FileImage", markdown: "FileText", pr: "GitPullRequest" } as const;

function useResultText(url: string) {
  const [state, setState] = useState<{ url: string; text: string | null } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetchBoundedChunks(url, 512_000, controller.signal)
      .then((chunks) => {
        const decoder = new TextDecoder();
        const text = chunks.map((chunk) => decoder.decode(chunk, { stream: true })).join("") + decoder.decode();
        if (!controller.signal.aborted) setState({ url, text });
      })
      .catch(() => { if (!controller.signal.aborted) setState({ url, text: null }); });
    return () => controller.abort();
  }, [url]);
  return state?.url === url ? state.text : undefined;
}

function ExternalReport({ url }: { url: string }) {
  const text = useResultText(url);
  if (text === undefined) return <p role="status">Loading report…</p>;
  return text === null ? <p>Preview unavailable. Use Open original to view the report.</p> : <Markdown content={text} />;
}

function PullRequestPreview({ url, environmentId }: { url: string; environmentId: string | null }) {
  const address = pullRequestAddress(new URL(url))!;
  const cached = useRpcKeyedQuery({
    pluginId: "bb--github-pr-status",
    contract: githubPrStatus,
    method: "pullRequests",
    keys: environmentId ? [environmentId] : [],
  });
  const pr = environmentId ? cached.data?.[environmentId]?.pullRequest : undefined;
  const isSamePr = pr && pr.url.replace(/\/$/, "") === `https://github.com/${address.owner}/${address.repo}/pull/${address.number}`;
  const text = useResultText(`https://api.github.com/repos/${address.owner}/${address.repo}/pulls/${address.number}`);
  let publicData: z.infer<typeof publicPullRequest> | null = null;
  if (text) {
    try {
      const parsed = publicPullRequest.safeParse(JSON.parse(text));
      if (parsed.success) publicData = parsed.data;
    } catch {
      // Keep the link and the workspace's available PR status.
    }
  }
  const status = publicData?.merged ? "merged" : publicData?.draft ? "draft" : publicData?.state ?? (isSamePr ? pr.state : null);
  return (
    <div className="grid gap-3">
      <p className="text-xs text-muted-foreground">{address.owner}/{address.repo} #{address.number}</p>
      <h3 className="text-base font-medium">{publicData?.title ?? (isSamePr ? pr.title : "Pull request")}</h3>
      {status && <p className="text-xs capitalize text-muted-foreground">{status}</p>}
      {publicData?.body && <Markdown content={publicData.body} />}
      {text === undefined && !isSamePr && <p role="status">Loading pull request…</p>}
      {text !== undefined && !publicData && !isSamePr && <p>Details are unavailable. Use Open original to view the pull request on GitHub.</p>}
    </div>
  );
}

function ExternalImage({ url, label }: { url: string; label: string }) {
  const [failed, setFailed] = useState(false);
  return failed
    ? <p>Preview unavailable. Use Open original to view the image.</p>
    : <img src={url} alt={label} referrerPolicy="no-referrer" className="mx-auto block max-w-full object-contain" onError={() => setFailed(true)} />;
}

function ExternalPdf({ url, label }: { url: string; label: string }) {
  const [preview, setPreview] = useState<{ url: string; objectUrl: string | null } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void (async () => {
      try {
        const chunks = await fetchBoundedChunks(url, 25_000_000, controller.signal);
        const pdf = new Blob(chunks.map((chunk) => chunk.slice().buffer), { type: "application/pdf" });
        if (await pdf.slice(0, 5).text() !== "%PDF-") throw new Error("Invalid PDF");
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(pdf);
        setPreview({ url, objectUrl });
      } catch {
        if (!controller.signal.aborted) setPreview({ url, objectUrl: null });
      }
    })();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url]);

  if (preview?.url !== url) return <p className="p-4 text-sm" role="status">Loading PDF…</p>;
  return preview.objectUrl
    ? <iframe src={preview.objectUrl} title={label} className="min-h-0 w-full flex-1 border-0" />
    : <p className="p-4 text-sm">Preview unavailable. Use Open original to view the PDF.</p>;
}

function ExternalResultPanel({ params }: ExperimentalThreadActionTabProps) {
  const panel = useAppPanel();
  const navigate = useBbNavigate();
  const motion = usePanelEnterMotion();
  const parsed = resultParams.safeParse(params);
  const artifact = parsed.success ? webResult(parsed.data.url, parsed.data.label) : null;
  return (
    <div ref={motion} className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2.5">
        <p className="min-w-0 flex-1 truncate text-sm font-medium">{artifact?.label ?? "Result preview"}</p>
        {artifact && (
          <a href={artifact.url} target="_blank" rel="noopener noreferrer" className="shrink-0 px-1 text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={(event) => {
            if (event.button === 0 && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey && navigate.openUrl(artifact.url)) event.preventDefault();
          }}>Open original</a>
        )}
        <button type="button" aria-label="Close result preview" className="flex size-7 shrink-0 items-center justify-center rounded-full hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring" onClick={() => panel.close()}>
          <Icon name="X" className="size-4" aria-hidden />
        </button>
      </header>
      {artifact?.kind === "pdf" ? (
        <ExternalPdf url={artifact.url} label={artifact.label} />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto p-4 text-sm">
          {!artifact && <p>Open a result from a helper card to see it here.</p>}
          {artifact?.kind === "image" && <ExternalImage key={artifact.url} url={artifact.url} label={artifact.label} />}
          {artifact?.kind === "markdown" && <ExternalReport url={artifact.url} />}
          {artifact?.kind === "pr" && parsed.success && <PullRequestPreview url={artifact.url} environmentId={parsed.data.environmentId} />}
        </div>
      )}
    </div>
  );
}

export function registerResultPanel(app: PluginAppBuilder) {
  app.slots.experimental_tab({
    ...RESULT_TAB,
    title: "Result preview",
    icon: "FileText",
    layout: "flush",
    useVisible: function useResultPreviewVisibility() {
      return useSharedNullRpcQuery(teamContract, "getSimpleMode").data?.on === true;
    },
    component: ExternalResultPanel,
  });
}

export function ResultLinks({ output, threadId, environmentId, workspace, attributes }: {
  threadId: string;
  output: string;
  environmentId: string | null;
  workspace: string | null;
  attributes: Readonly<Record<string, string>>;
}) {
  const navigate = useBbNavigate();
  const panel = useAppPanel();
  const [error, setError] = useState(false);
  const artifacts = resultArtifacts({ attributes, output, threadId, workspace });
  if (!artifacts.length) return null;
  return (
    <div className="mt-3">
      <ul className="m-0 grid list-none gap-1.5 p-0" aria-label="Results">
        {artifacts.map((artifact) => (
          <li key={
            artifact.source === "web" ? artifact.url : `${artifact.source}:${artifact.path}`}>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-xl bg-foreground/[0.03] px-2.5 py-2 text-left text-[13px] outline-none ring-[0.5px] ring-foreground/10 hover:bg-foreground/[0.08] focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => {
                const accepted = artifact.source === "web"
                  ? panel.openTab({ tab: RESULT_TAB, params: { url: artifact.url, label: artifact.label, environmentId }, title: artifact.label })
                  : artifact.source === "storage"
                    ? navigate.experimental_openFilePreview({ target: { kind: "thread-storage", threadId, path: artifact.path }, location: null })
                    : environmentId !== null && navigate.experimental_openFilePreview({ target: { kind: "workspace", environmentId, path: artifact.path }, location: null });
                setError(!accepted);
              }}
            >
              <Icon name={kindIcons[artifact.kind]} fallback="FileText" className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{artifact.label}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{kindNames[artifact.kind]}</span>
              <Icon name="ChevronRight" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {error && <p className="mt-1 text-xs text-destructive" role="alert">Couldn’t open the result preview.</p>}
    </div>
  );
}
