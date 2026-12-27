import type { ComposerDraft, ComposerMention } from "@get-bb/plugin-sdk/app";
import type { Command } from "./catalog";
import { labels } from "./labels";

function shortName(name: string) {
  return name.slice(name.lastIndexOf(":") + 1);
}

export function available(commands: Command[], counts: Record<string, number>) {
  const unique = new Map<string, Command>();
  for (const item of commands) {
    if (item.source !== "skill" || item.submitOnSelect) continue;
    const { name, origin, pluginId, argumentHint, description } = item;
    unique.set(JSON.stringify([name, origin, pluginId, argumentHint, description]), item);
  }
  const skills = Array.from(unique, ([key, command]) => {
    const { name } = command;
    const order = labels.findIndex(([names]) => names.includes(name));
    const [, title, description, goal, icon, keywords] = labels[order] ?? [];
    return {
      tokens: indexSkill(command, title, description, goal, keywords),
      key, command, name, title: title ?? name, description: description ?? command.description,
      goal, icon: icon ?? "name", order: order < 0 ? Infinity : order,
      count: Object.hasOwn(counts, name) ? counts[name] : 0,
      source: "",
    };
  });
  const seen = new Map<string, number>();
  for (const { name } of skills) seen.set(shortName(name), (seen.get(shortName(name)) ?? 0) + 1);
  for (const skill of skills) {
    if (seen.get(shortName(skill.name))! < 2) continue;
    const { name, pluginId, origin } = skill.command;
    skill.source = [pluginId ?? name.slice(0, Math.max(0, name.lastIndexOf(":"))), origin].filter(Boolean).join(" · ");
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}
export type Skill = ReturnType<typeof available>[number];

export function picks(skills: Skill[]) {
  return [...skills].sort((a, b) => b.count - a.count || a.order - b.order).slice(0, 5);
}

function near(a: string, b: string) {
  if (a.length < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i)
    || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

const filler = new Set(("this that it me my the a an to for of in on with let lets say please can you i want need help " +
  "make do get just some something like about really very give use").split(" "));

function words(value: string) {
  return value.toLowerCase().replace(/['’]/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function stem(word: string) {
  if (/^simpl(e|er|y|ify|ifying)$/.test(word)) return "simple";
  if (word.endsWith("ing") && word.length > 5) {
    const root = word.slice(0, -3).replace(/([gnpt])\1$/, "$1");
    return /(?:imat|writ|creat)$/.test(root) ? root + "e" : root;
  }
  return word.length > 3 && !/(ss|us|is)$/.test(word) ? word.replace(/s$/, "") : word;
}

const synonyms = new Map<string, string[]>();
for (const group of [
  "simple plain easy explain unslop clarify",
  "bot agent team many multiple parallel swarm workflow loop",
  "hide show tool call step",
  "bug error crash broken slow debug diagnose",
  "animate animation motion movement transition",
  "design ui interface layout",
  "review audit check inspect",
  "plan strategy roadmap",
  "find search research lookup",
  "write rewrite edit",
]) {
  const terms = group.split(" ");
  for (const term of terms) synonyms.set(term, terms);
}

// Build once per catalog, keeping provider details even for relabeled skills.
function indexSkill(command: Command, ...curated: (string | undefined)[]) {
  const tokens = new Map<string, number>();
  function add(value: string, weight: number) {
    for (const word of words(value)) {
      tokens.set(word, Math.max(weight, tokens.get(word) ?? 0));
      const root = stem(word);
      tokens.set(root, Math.max(weight, tokens.get(root) ?? 0));
    }
  }
  add(command.name, 6);
  add(curated.join(" "), 5);
  add([command.description, command.argumentHint].join(" "), 3);
  return tokens;
}

function relevance(tokens: Map<string, number>, term: string) {
  const root = stem(term);
  // “Simplify” in a label is stronger than “simple” in a template name.
  let best = tokens.get(term) ?? Math.min(4.5, tokens.get(root) ?? 0);
  for (const related of synonyms.get(root) ?? []) {
    const weight = tokens.get(related);
    if (weight) best = Math.max(best, weight >= 5 ? 4 : 2);
  }
  if (best >= 5) return best;
  for (const [word, weight] of tokens) {
    if (word.startsWith(term)) best = Math.max(best, weight - 0.5);
    else if (!best && near(term, word)) best = 1;
  }
  return best;
}

export function search(skills: Skill[], query: string) {
  const q = query.trim().toLowerCase();
  const all = [...new Set(words(q))];
  const meaningful = all.filter(term => !filler.has(term));
  const terms = meaningful.length ? meaningful : all;
  return skills.flatMap(skill => {
    const name = skill.name.toLowerCase();
    const title = skill.title.toLowerCase();
    const literal = name === q ? 4 : name.startsWith(q) ? 3 : name.includes(q) ? 2 : 0;
    const phrase = title === q || (q.includes(" ") && near(q, title));
    let score = 0;
    let coverage = 0;
    for (const term of terms) {
      const value = relevance(skill.tokens, term);
      if (value) coverage++;
      score += value;
    }
    if (!literal && !score && !phrase) return [];
    // Literal names always win. Reward matching several distinct words.
    const rank = literal || (phrase ? 1 : 0);
    score += Math.max(0, coverage - 1) * 3;
    const showName = !!literal || words(name).some(word => terms.some(term => near(term, word)));
    return [{ skill, rank, score, showName }];
  }).sort((a, b) => b.rank - a.rank || b.score - a.score ||
    b.skill.count - a.skill.count || a.skill.order - b.skill.order).slice(0, 8);
}

export function insertSkill(draft: ComposerDraft, from: number, token: string, skill: Command): ComposerDraft {
  const end = from + token.length;
  if (draft.text.slice(from, end) !== token || draft.mentions.some(m => m.from < end && m.to > from)) return draft;
  const { name, origin, argumentHint } = skill;
  const value = "/" + name;
  const mention: ComposerMention = { kind: "command", trigger: "/", name, source: "skill", origin, argumentHint,
    label: name, from, to: from + value.length };
  const suffix = draft.text.slice(end);
  const replacement = value + (/^\s/.test(suffix) ? "" : " ");
  const shift = replacement.length - token.length;
  return {
    text: draft.text.slice(0, from) + replacement + suffix,
    mentions: [...draft.mentions.filter(m => m.to <= from), mention,
      ...draft.mentions.filter(m => m.from >= end).map(m => ({ ...m, from: m.from + shift, to: m.to + shift }))],
  };
}
