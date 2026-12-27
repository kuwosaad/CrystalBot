import { experimental_useRpcMutation as useRpcMutation } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { MAX_TEAM_MEMBERS, sameMembers, savedTeamsContract, type SavedTeam } from "./saved-teams-contract";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { TEAM_NAME_MAX, type RoleRecord } from "../team/team";

const button = "min-h-[44px] min-w-[44px] rounded-xl px-3 text-sm font-medium disabled:opacity-50";
const quiet = button + " text-muted-foreground hover:bg-accent hover:text-foreground";
const field = "min-h-[44px] w-full min-w-0 rounded-xl border border-border bg-background px-3 text-base text-foreground";

export function SaveMentionTeam({ roles }: { roles: readonly RoleRecord[] }) {
  if (roles.length < 2 || roles.length > MAX_TEAM_MEMBERS || new Set(roles.map((role) => role.name)).size !== roles.length) return null;
  const members = roles.map(({ name, createdAt, roleId }) => ({ name, createdAt, ...(roleId ? { roleId } : {}) }));
  const labels = roles.map(({ name, displayName }) =>
    displayName && displayName !== name ? displayName + " (@" + name + ")" : name).join(" · ");
  return <TeamEditor key={
    JSON.stringify(members)} members={members} labels={labels} />;
}

function TeamEditor({ members, labels }: { members: SavedTeam["members"]; labels: string }) {
  const query = useSharedNullRpcQuery(savedTeamsContract, "listSavedTeams");
  const save = useRpcMutation({ contract: savedTeamsContract, method: "saveTeam" });
  const forget = useRpcMutation({ contract: savedTeamsContract, method: "forgetTeam" });
  const [version, setVersion] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [replace, setReplace] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = save.isPending || forget.isPending;
  const teams = query.data;
  if (query.error) return <button type="button" className={quiet} onClick={() => void query.refetch()}>
    Couldn’t load teams. Try again
  </button>;
  if (!teams) return null;
  const match = teams.find((team) => sameMembers(team.members, members));
  const current = teams.find((team) => team.version === version);

  function edit(team?: SavedTeam) {
    setVersion(team?.version ?? "");
    setName(team?.name ?? "");
    setReplace(false);
    setConfirm(false);
    setError(null);
  }

  async function apply() {
    if (busy || (version && !current)) return;
    setError(null);
    try {
      const problem = confirm && current
        ? await forget.mutate({ version: current.version, confirmed: true })
        : await save.mutate({ version: current?.version ?? null, name: name.trim(), members: current && !replace ? current.members : members });
      if (problem) setError(problem);
      else setVersion(null);
    } catch {
      setError("Couldn’t update saved teams. Try again.");
    }
  }

  if (version === null) return <button type="button" className={quiet} onClick={() => edit(match)}>
    {match ? "Edit team" : "Save team"}
  </button>;

  const changed = version !== "" && !current;
  const renamed = current && current.members.length > 0 && name.trim() !== current.name;
  const canSave = name.trim() && (!current || replace || renamed);
  return <div className="mx-2 mb-1 max-h-[45dvh] space-y-2 overflow-y-auto rounded-xl border border-border bg-card p-3 text-sm text-foreground [overflow-wrap:anywhere]"
    role="group" aria-label="Team settings" onKeyDown={(event) => {
      event.stopPropagation();
      if (event.key === "Escape" && !busy) setVersion(null);
      if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
    }}>
    {changed ? <p role="alert">This team changed. Close and reopen to see it.</p>
      : confirm && current ? <p>Forget “{current.name}”? Your bots and chats stay as they are.</p>
      : <>
        {teams.length > 0 && <select className={field} aria-label="Manage teams" value={version} disabled={busy}
          onChange={(event) => edit(teams.find((team) => team.version === event.target.value))}>
          {(!match || !version) && <option value="">New team</option>}
          {teams.map((team) => <option key={team.version} value={team.version}>{team.name}</option>)}
        </select>}
        <input className={field} aria-label="Team name" placeholder="Team name" maxLength={TEAM_NAME_MAX} value={name}
          disabled={busy} onChange={(event) => setName(event.target.value)} />
        {current && current !== match && <>
          <p className="text-muted-foreground">{current.members.length ? current.members.map((m) => m.name).join(" · ") : "A bot is no longer available."}</p>
          {!match && <label className="flex min-h-[44px] items-center gap-2">
            <input type="checkbox" checked={replace} disabled={busy} onChange={(event) => setReplace(event.target.checked)} />
            Replace with the bots in this draft
          </label>}
        </>}
        {(!current || current === match || replace) && <p>{labels}</p>}
      </>}
    {error && <p role="alert">{error}</p>}
    <div className="flex flex-wrap items-center gap-1">
      {!changed && <button type="button" className={button + " bg-foreground text-background"} onClick={apply}
        disabled={busy || (!confirm && !canSave)}>{confirm ? "Forget team" : "Save"}</button>}
      <button type="button" className={quiet} disabled={busy} onClick={() => setVersion(null)}>Cancel</button>
      {current && !confirm && <button type="button" className={quiet + " ml-auto"} disabled={busy}
        onClick={() => { setConfirm(true); setError(null); }}>Forget…</button>}
    </div>
  </div>;
}
