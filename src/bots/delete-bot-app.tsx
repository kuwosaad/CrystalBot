import { experimental_useRpcMutation as useRpcMutation, experimental_useRpcQuery as useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useLayoutEffect, useRef, useState } from "react";
import { botDefaultsContract as contract } from "../team/team";

type Props = { role: string; expectedRoleId: string; displayName: string; onDeleted: () => void };
const button = "min-h-11 rounded-full px-4 text-sm font-medium disabled:opacity-50";

export function DeleteBot(props: Props) {
  const [open, setOpen] = useState(false);
  if (props.role.toLowerCase() === "chief") return null;
  return <div className="mt-3 border-t border-border pt-3" data-delete-bot="">
    {open ? <ConfirmDelete {...props} cancel={() => setOpen(false)} /> :
      <button type="button" className={`${button} text-destructive hover:bg-destructive/10`} onClick={() => setOpen(true)}>Delete bot</button>}
  </div>;
}

function ConfirmDelete({ role, expectedRoleId, displayName, onDeleted, cancel }: Props & { cancel: () => void }) {
  const input = { role, expectedRoleId };
  const learning = useRpcQuery({ contract, method: "botHasLearning", input });
  const remove = useRpcMutation({ contract, method: "deleteBot" });
  const [lateLearning, setLateLearning] = useState(false);
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const hasLearning = lateLearning || learning.data === true;
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    panel.current?.focus();
    panel.current?.scrollIntoView?.({ block: "nearest" });
  }, [hasLearning, failed, learning.error]);
  async function confirm() {
    setBusy(true);
    setFailed(false);
    try {
      const result = await remove.mutate({ ...input, confirmed: true, deleteLearning: hasLearning && approved });
      if (result === "deleted") return onDeleted();
      setLateLearning(true);
    } catch { setFailed(true); }
    setBusy(false);
  }
  return <div ref={panel} tabIndex={-1} role="group" aria-label="Confirm deletion" className="space-y-2 px-3 text-sm outline-none">
    <strong className="break-words">Delete {displayName}?</strong>
    <p>This removes the bot from your sidebar. You’ll keep all its chats. They’ll no longer be assigned to this bot.</p>
    {hasLearning && <>
      <p>This bot has saved learning history. Deleting it is permanent.</p>
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={approved} disabled={busy} onChange={event => setApproved(event.target.checked)} />
        Also delete learning history
      </label>
    </>}
    {(failed || learning.error) && <p role="alert" className="text-destructive">Couldn’t delete this bot. Reopen Bot settings and try again.</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={busy} className={`${button} ring-1 ring-border`} onClick={cancel}>Cancel</button>
      <button type="button" disabled={busy || !!learning.error || learning.data === undefined || (hasLearning && !approved)}
        className={`${button} bg-destructive text-destructive-foreground`} onClick={confirm}>{busy ? "Deleting…" : "Delete bot"}</button>
    </div>
  </div>;
}
