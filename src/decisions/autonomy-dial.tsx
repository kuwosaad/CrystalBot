import { experimental_useRpcMutation as useRpcMutation, experimental_useRpcQuery as useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import { autonomyContract } from "./autonomy-contract";
import { BUILTIN_RULES, isBuiltinRule } from "./autonomy-policy-contract";

const button = "inline-flex min-h-11 max-w-full items-center justify-center rounded-[10px] px-3 text-sm outline-none ring-1 ring-border hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:min-h-9";

const dialChoices = [
  ["careful", "Careful"],
  ["approve-for-me", "Approve for me"],
  ["hands-off-bounded", "Hands-off"],
] as const;

export function AutonomyDial() {
  const query = useRpcQuery({ contract: autonomyContract, method: "getAutonomy", input: null });
  const setMode = useRpcMutation({ contract: autonomyContract, method: "setAutonomyMode" });
  const stop = useRpcMutation({ contract: autonomyContract, method: "revokeAutonomyRule" });
  const undo = useRpcMutation({ contract: autonomyContract, method: "revokeAutonomyReceipt" });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const data = query.data;
  const expires = data?.mode === "hands-off-bounded" ? data.policy.lease?.expiresAt : undefined;
  useEffect(() => {
    if (!expires) return;
    const timer = setTimeout(() => void query.refetch(), Math.max(0, expires - Date.now()));
    return () => clearTimeout(timer);
  }, [expires, query.refetch]);

  async function change(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await action();
      await query.refetch();
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }

  if (query.error) return <div className="mt-2 text-sm">Couldn’t check approvals. <button type="button" className={button} onClick={() => void query.refetch()}>Retry</button></div>;
  if (!data) return null;
  const { mode, receipts, policy, rules } = data;
  function stopRule(id: string) {
    void change(async () => {
      if (!(await stop.mutate({ id })).revoked) throw new Error("Rule unavailable");
    });
  }

  return <section data-autonomy-dial="" className="mt-3 text-sm">
    <div role="group" aria-label="Autonomy" className="flex rounded-xl bg-accent/60 p-1">
      {dialChoices.map(([value, label]) => <button type="button" key={value}
        className="min-h-11 min-w-0 grow rounded-lg px-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm sm:min-h-9 sm:text-sm"
        aria-pressed={mode === value} disabled={busy}
        onClick={() => void change(() => setMode.mutate(value === "hands-off-bounded"
          ? { mode: value, lease: { durationMs: 3_600_000, threadIds: null } }
          : { mode: value }))}>{label}</button>)}
    </div>
    <p className="mx-1 mb-0 mt-2 text-xs text-muted-foreground">
      {expires ? `Hands-off in all chats until ${new Date(expires).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. Then back to ${policy.baseMode === "careful" ? "Careful" : "Approve for me"}.`
        : mode === "careful" ? "Only routine steps run automatically. Hands-off lasts an hour in all chats."
        : "Routine and reversible steps run automatically. Hands-off lasts an hour in all chats."}
      {" "}Commits and sensitive actions still need you.
    </p>
    {failed && <p role="alert">Couldn’t confirm the change. Check the log and try again.</p>}
    <details data-autonomy-log="">
      <summary className="min-h-11 cursor-pointer px-1 py-3 font-medium">Auto-approved log</summary>
      <p className="mt-0 text-xs text-muted-foreground">Undo or stop a rule to ask first next time. This won’t reverse work already done.</p>
      {rules.map(rule => <div key={rule.id} className="flex items-center justify-between gap-2 py-2">
        <span className="min-w-0 wrap-anywhere">{rule.pattern ?? rule.category.replaceAll("-", " ")}</span>
        <button type="button" className={button} disabled={busy} onClick={() => stopRule(rule.id)}>Stop rule</button>
      </div>)}
      {!receipts.length && <p className="text-muted-foreground">No automatic approvals yet.</p>}
      {receipts.map(row => {
        const stopped = row.revokedAt !== null || Object.hasOwn(policy.tightened, row.ruleId);
        const label = isBuiltinRule(row.ruleId) ? BUILTIN_RULES[row.ruleId] : "Saved rule";
        return <div key={row.id} className="flex items-center justify-between gap-2 border-t border-border py-2">
          <div className="min-w-0 wrap-anywhere">
            <div>{row.summary}</div>
            <div className="text-xs text-muted-foreground">{label} · {new Date(row.timestamp).toLocaleString()}
              {row.outcome === "unconfirmed" && " · Not confirmed"}{stopped && " · Stopped"}</div>
          </div>
          {!stopped && <button type="button" className={`${button} shrink-0`} disabled={busy}
            onClick={() => row.revocable ? void change(async () => {
              const { status } = await undo.mutate({ id: row.id });
              if (status !== "revoked" && status !== "already_revoked") throw new Error("Receipt unavailable");
            }) : stopRule(row.ruleId)}>{row.revocable ? "Undo" : "Stop rule"}</button>}
        </div>;
      })}
    </details>
  </section>;
}
