import { experimental_useRpcMutation as useRpcMutation } from "@get-bb/plugin-sdk/app";
import { useEffect, useId, useMemo, useState } from "react";
import type { BotProfile } from "./bot-profile-contract";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { teamContract, botDefaultsContract, ROLE_DESCRIPTION_MAX, TEAM_NAME_MAX } from "../team/team";
import { useAsyncAction } from "../interface/ui-shared";

export function useBotProfiles() {
  const query = useSharedNullRpcQuery(teamContract, "listRoles");
  const profiles: Record<string, BotProfile> = useMemo(() => Object.fromEntries((query.data ?? []).map(role =>
    [role.name, { displayName: role.displayName ?? role.name, description: role.description }])), [query.data]);
  return { ...query, profiles, loaded: query.data !== undefined,
    displayName: (name: string) => profiles[name]?.displayName ?? name };
}

const field = "mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring";
const button = "min-h-11 rounded-full px-4 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

export function BotProfileEditor({ name }: { name: string }) {
  const query = useBotProfiles();
  const save = useRpcMutation({ contract: botDefaultsContract, method: "updateBot" });
  const action = useAsyncAction<string | null>(null);
  const [draft, setDraft] = useState<BotProfile | null>(null);
  const [confirmed, setConfirmed] = useState<BotProfile | null>(null);
  const [saved, setSaved] = useState(false);
  const id = useId();
  const current = query.profiles[name];
  useEffect(() => {
    if (confirmed && current?.displayName === confirmed.displayName && current.description === confirmed.description) setConfirmed(null);
  }, [confirmed, current]);
  const baseline = confirmed ?? current ?? { displayName: name, description: "" };
  const value = draft ?? baseline;
  const dirty = value.displayName !== baseline.displayName || value.description !== baseline.description;
  const normalized = value.displayName.trim().replace(/\s+/g, " ");
  const duplicate = Object.entries(query.profiles).some(([key, profile]) => key !== name && [key, profile.displayName].some((label) => label.toLocaleLowerCase() === normalized.toLocaleLowerCase()));
  const validation = !normalized ? "Enter a name." : duplicate ? "A bot with that name already exists." : null;
  const busy = action.busy;
  function change(patch: Partial<BotProfile>) { setDraft({ ...value, ...patch }); setSaved(false); action.setError(null); }
  function cancel() { setDraft(null); setConfirmed(null); setSaved(false); action.setError(null); }
  return <form className="space-y-3 px-2 pb-4" aria-label="Name and role" onSubmit={(event) => {
    event.preventDefault();
    if (!dirty || validation || !current || busy) return;
    void action.run(async () => {
      const result = await save.mutate({ role: name,
        ...(value.displayName === baseline.displayName ? {} : { displayName: value.displayName }),
        ...(value.description === baseline.description ? {} : { description: value.description }) });
      setConfirmed({ displayName: result.displayName ?? name, description: result.description }); setDraft(null); setSaved(true);
      void query.refetch();
    }, (error) => error instanceof Error ? error.message : "Couldn't save the name and role.");
  }}>
    <label className="block text-sm" htmlFor={`${id}-name`}>Name
      <input id={`${id}-name`} className={field} value={value.displayName} maxLength={TEAM_NAME_MAX} disabled={!current || busy} onChange={(event) => change({ displayName: event.target.value })} aria-invalid={dirty && Boolean(validation)} aria-describedby={dirty && validation ? `${id}-error` : undefined} />
    </label>
    <label className="block text-sm" htmlFor={`${id}-description`}>Role description
      <textarea id={`${id}-description`} className={`${field} min-h-24 resize-y`} value={value.description} maxLength={ROLE_DESCRIPTION_MAX} disabled={!current || busy} onChange={(event) => change({ description: event.target.value })} />
    </label>
    <div className="flex flex-wrap items-center gap-2">
      <button className={`${button} bg-foreground text-background`} disabled={!current || !dirty || Boolean(validation) || busy} type="submit">{busy ? "Saving…" : "Save"}</button>
      <button className={`${button} hover:bg-accent`} disabled={!dirty || busy} type="button" onClick={cancel}>Cancel</button>
      {saved && <span role="status" className="text-sm text-muted-foreground">Saved</span>}
    </div>
    {dirty && validation && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{validation}</p>}
    {action.error && <p role="alert" className="text-sm text-destructive">{action.error}</p>}
    {!current && <p role={query.error ? "alert" : "status"} className="text-sm text-muted-foreground">{query.error ? "Couldn't load the name and role." : "Loading…"}{query.error && <button type="button" className={button} onClick={() => void query.refetch()}>Retry</button>}</p>}
  </form>;
}
