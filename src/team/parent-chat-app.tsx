import {
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_useRpcMutation as useRpcMutation,
  useBbNavigate,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { parentThreadContract } from "./parent-threads";

export function ParentChatPage({ subPath }: PluginNavPanelProps) {
  const { data: parents } = useSharedNullRpcQuery(parentThreadContract, "listParentThreads");
  const welcome = parents?.length === 0;
  const navigate = useBbNavigate();
  const start = useRpcMutation({ contract: parentThreadContract, method: "startParentThread" });
  const projectId = /^[A-Za-z0-9_-]{1,128}$/.test(subPath) ? subPath : undefined;

  return (
    <div className="flex h-full flex-col overflow-y-auto p-4">
      <div className="m-auto w-full max-w-[640px] rounded-2xl border border-border bg-background p-4 shadow-sm sm:p-6">
        <h1 className="mb-2 text-sm font-medium text-muted-foreground">Chief</h1>
        {welcome && <p className="mb-5 text-lg leading-relaxed">Hey there, how are you? I’m your new Chief. What would you like to do?</p>}
        <NewThreadComposer
          draftKey={`hotz:parent-chat:${projectId ?? "default"}`}
          layout="document"
          focusRequest={1}
          defaultProjectId={projectId}
          defaultPermissionMode="auto"
          placeholder="Reply to Chief…"
          onSubmit={async (request) => {
            const { threadId } = await start.mutate({ request });
            navigate.toThread(threadId);
          }}
        />
        {start.error && <p role="alert" className="mt-2 text-sm text-destructive">Couldn’t start your chat. Please try again.</p>}
      </div>
    </div>
  );
}
