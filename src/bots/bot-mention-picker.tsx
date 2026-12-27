import { experimental_usePluginId as usePluginId, experimental_useRpcQuery as useRpcQuery, useComposer, type ComposerMention } from "@get-bb/plugin-sdk/app";
import { useLayoutEffect, useRef, useState } from "react";
import { ComposerPicker, usePickerTrigger, type Trigger } from "../chat/composer-picker";
import { createPortal } from "react-dom";
import { BOT_MENTION_PROVIDER, botMentionId, botMentionsContract, matchingBots, parseBotMentionId, type BotMentionSource } from "./bot-mentions-contract";
import { MentionBotAvatarIcon } from "./bot-mentions-icons";
import { SaveMentionTeam } from "./saved-teams-app";
import { savedTeamsContract } from "./saved-teams-contract";
import { useSharedNullRpcQuery } from "../interface/shared-rpc-query";
import { useRoles } from "../interface/simple-mode-app";
import { roleIdentity, type RoleRecord } from "../team/team";

type Recipient = RoleRecord & { icon: string };

type Choice = { key: string; title: string; subtitle: string; recipients: Recipient[] };

export function NewRoleMentionPicker({ selected }: { selected: string[] }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [role, setRole] = useState<string | null>(null);
  useLayoutEffect(() => {
    const page = anchor.current?.closest("[data-role-chat-page]");
    setRole(page?.querySelector("[data-role-chat-identity]")?.getAttribute("data-role-chat-identity") ?? null);
  }, []);
  return <>
    <span ref={anchor} hidden />
    {role && <BotMentionPicker source={{ draftRole: role }} selected={selected} />}
  </>;
}

export function BotMentionPicker({ source, selected }: { source: BotMentionSource; selected: string[] }) {
  const composer = useComposer();
  const pluginId = usePluginId();
  const { draft } = composer;
  const roles = useRoles();
  const choices = useRpcQuery({ contract: botMentionsContract, method: "botMentionChoices", input: source });
  const teams = useSharedNullRpcQuery(savedTeamsContract, "listSavedTeams");
  const { anchor, trigger, nativeFrom, setNativeFrom } = usePickerTrigger(draft, "@");

  const eligible = roles.loaded && !roles.stale && !choices.error ? choices.data?.flatMap(choice => {
    const role = roles.records.find(r => r.name === choice.name && roleIdentity(r) === choice.identity);
    return role ? [{ ...role, icon: choice.icon }] : [];
  }) ?? [] : [];
  const query = trigger?.token.slice(1) ?? "";
  const search = query.trim().toLocaleLowerCase();
  const picked = eligible.filter(role => selected.includes(role.name));
  const current = draft.mentions.every(mention => {
    if (mention.kind !== "plugin" || mention.provider !== BOT_MENTION_PROVIDER || mention.pluginId !== pluginId) return true;
    const id = parseBotMentionId(mention.id);
    return picked.some(role => role.name === id?.name &&
      (id.identity === undefined ? !role.roleId : id.identity === roleIdentity(role)));
  });
  const options: Choice[] = [];
  const groups: Choice[] = [];
  if (trigger && !teams.error && current) {
    for (const team of teams.data ?? []) {
      const name = team.name.toLocaleLowerCase();
      if (!name.includes(search)) continue;
      const members = team.members.flatMap(member => eligible.filter(
        role => role.name === member.name && roleIdentity(role) === roleIdentity(member)));
      if (members.length !== team.members.length || !members.length || members.every(role => picked.includes(role))) continue;
      const group = { key: "team:" + team.version, title: team.name, recipients: members,
        subtitle: "Team · " + members.map(role => role.displayName || role.name).join(" · ") };
      if (name === search) groups.unshift(group);
      else groups.push(group);
    }
  }
  if (trigger) {
    for (const role of matchingBots(eligible, query)) {
      if (picked.includes(role)) continue;
      const title = role.displayName || role.name;
      const duplicate = eligible.some(other => other !== role && (other.displayName || other.name) === title);
      options.push({ key: "bot:" + role.name, title,
        subtitle: duplicate ? "@" + role.name + " · " + role.description : role.description, recipients: [role] });
    }
  }

  // Never make a group the default recipient when the user just typed @.
  const exactTeam = groups[0]?.title.toLocaleLowerCase() === search;
  const groupIndex = exactTeam && !options.some(bot => bot.title.toLocaleLowerCase() === search)
    ? 0 : Math.min(3, options.length);
  options.splice(groupIndex, 0, ...groups);

  function choose(current: Trigger, choice: Choice) {
    const { from, token } = current;
    const end = from + token.length;
    let inserted = false;
    composer.replace(latest => {
      if (latest.text !== draft.text || latest.text.slice(from, end) !== token ||
          latest.mentions.some(m => m.from < end && m.to > from)) return latest;
      // A fast second tap can replace the trailing space just after a chip.
      let value = latest.mentions.some(m => m.to === from) ? " " : "";
      const added: ComposerMention[] = choice.recipients.filter(role => !picked.includes(role)).map(role => {
        const start = from + value.length;
        const label = role.displayName || role.name;
        value += "@" + label + " ";
        return { kind: "plugin", pluginId, provider: BOT_MENTION_PROVIDER, id: botMentionId(role),
          label, icon: role.icon, from: start, to: from + value.length - 1 };
      });
      if (/^\s/.test(latest.text.slice(end))) value = value.slice(0, -1);
      const delta = value.length - token.length;
      const before = latest.mentions.filter(m => m.to <= from);
      const after = latest.mentions.filter(m => m.from >= end).map(m => ({ ...m, from: m.from + delta, to: m.to + delta }));
      inserted = true;
      return { text: latest.text.slice(0, from) + value + latest.text.slice(end), mentions: [...before, ...added, ...after] };
    });
    if (inserted) composer.focus();
  }

  return <>
    <span hidden ref={anchor} />
    {current && picked.length > 1 && <SaveMentionTeam roles={picked} />}
    {trigger && trigger.from !== nativeFrom && options.length > 0 &&
      !draft.mentions.some(m => m.from <= trigger.from && m.to > trigger.from) && createPortal(
        <ComposerPicker title="Bots" key={trigger.from + trigger.token} trigger={trigger} options={options} choose={choice => choose(trigger, choice)}
          actions={[{ title: trigger.floating ? "Close" : "All mentions", run: () => {
            setNativeFrom(trigger.from);
            trigger.editor.focus({ preventScroll: true });
          } }]} render={option => <>
          {option.recipients.length === 1
            ? <MentionBotAvatarIcon recipient={option.recipients[0]} size={32} />
            : <span data-team-avatars="">{option.recipients.slice(0, 2).map(role =>
              <MentionBotAvatarIcon key={role.name} recipient={role} size={23} />)}</span>}
          <span data-bot-copy=""><strong>{option.title}</strong><span>{option.subtitle}</span></span>
        </>} />, trigger.menu)}
  </>;
}
