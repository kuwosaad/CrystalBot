type Request = {
  initiator: string; senderThreadId?: string | null; originPluginId?: string;
  systemMessageKind?: string; retryOfRequestId?: string; inputGroups?: unknown[];
  input: { type: string; text?: string; visibility?: string }[];
};

export function hasSystemLabel(kind?: string) {
  return kind !== undefined && kind !== "unlabeled";
}

export function typed(data: Request) {
  if (data.initiator !== "user" || data.originPluginId || data.senderThreadId ||
    hasSystemLabel(data.systemMessageKind) || data.retryOfRequestId || data.inputGroups?.length) return "";
  const text = data.input.filter(b => b.type === "text" && !b.visibility).map(b => b.text).join(" ").trim();
  // Legacy relays also arrived as user turns without any sender metadata.
  const assignment = /\b(you are|instructions|assigned|task|acceptance|worktree|review|report|return|chief|builder|bb team|owner)\b/gi;
  if (text.length > 300 && (text.match(assignment)?.length ?? 0) >= 2 &&
    /\b(only|do not|don.t|must|no|you are|instructions)\b/i.test(text)) return "";
  return /^(?:\[bb |# AGENTS\.md|automation:|test(?:ing)?\b|ping$)|\b(?:task slip|review packet|build-brief\.md|synthetic fixture)\b/i.test(text) ? "" : text;
}

const exempt = /\b(long|longer|full|detailed|comprehensive|exhaustive|draft|document|article|essay|report|in depth|in detail|write up|step by step)\b/i;
export function reminder(request: string, reply: string, next: string, chief: boolean) {
  if (!request || !next || exempt.test(request) || exempt.test(next)) return;
  const words = reply.replace(/^`{3}[^\n]*\n[\s\S]*?^`{3}.*$|^~~~[^\n]*\n[\s\S]*?^~~~.*$/gm, "")
    .split("\n").filter(line => !/^\s*\||\|.*\|/.test(line)).join(" ").match(/\S+/g)?.length ?? 0;
  const detail = /\b(results?|proof|tested|risks?|verification|checks?|steps?|evidence)\b/i.test(reply);
  const limit = chief ? detail ? 100 : 59 : detail ? 120 : 80;
  if (words > limit) return "[Private brevity] Last reply was " + words + " words. " +
    (chief ? "Stay under 60, up to 100 with detail." : "Aim for 80, up to 120 with detail.") + " Put extra detail in a file.";
}

export function classify(raw: string, previous = "") {
  const text = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (/\b(eli ?12|el ?12|(?:simpler|simple|easy|plain) (?:words|terms|language|english)|explain (?:simply|like)|short version|make (?:it|this) shorter|keep it short|too (long|complicated)|like i.m (12|twelve))\b/.test(text)
    && !/\b(ui|widget|button|interface|rule|prompt)\b/.test(text)) return "simplify";
  if (/\b(you (missed|forgot|didn.t|ignored)|i (already )?(told you|asked you|said|meant)|that.s (wrong|not what)|still (broken|not working|running)|why did you)\b/.test(text)
    || /^no[, .!]|\b(not what i|you (?:misunderstood|did not|haven.t|missed)|i (?:don.t think you|think you didn.t) understand|you got .* wrong|you were supposed to)\b/.test(text)) return "correct";
  if (text.length < 120 && (/\b(progress|prog|updates?|are you (done|stuck|there)|how.s it going|how far|what.s left|what happened|what.s happening|what.s going on|how (?:is|are) .*going|what (?:have you|did you) (?:finish|complete|do)|still (?:working|waiting))\b/.test(text)
    || /^(?:status|done|update|finished|eta|how long|how much longer|is it done|any news|how.s it|what now)[?.! ]*$/.test(text))) return "chase";
  if (/\b((show|send|give|share|open|see)\b.{0,50}\b(preview|build|screenshot|demo|result|diagram|recording|mockup|video|link|file)|show me (it|this|that|how|what)|let me see it|what .*looks? like|preview (?:it|this)|where.s the (?:link|preview))\b/.test(text)) return "show";
  if (text.length < 160 && (/\b(continue|keep going|go ahead|carry on|get it done|make it happen|finish it|install (?:it|this|the build)|go for it)\b/.test(text)
    || /^(?:(?:yes|please|ok|and)[,. ]+)*(?:go on|resume|proceed|install|do it|ship it|start|go)(?: now| please)?[.! ]*$/.test(text))) {
    if (/\?\s*$|\b(shall i|should i|do you want me to|approve|permission)\b/i.test(previous.slice(-300))) return;
    return "continue";
  }
}
