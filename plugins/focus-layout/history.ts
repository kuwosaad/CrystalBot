const priority = ["Needs you", "Working", "Helpers working", "Unread"]
const statuses = [...priority, "Stopped", "Send failed", "Offline", "Archived"]

export const isWorking = (status: string) => status === "Working" || status === "Helpers working"

// BotThreadList renders the real title in its own span, even when it ends in
// a status word. Only interpret the part the host appended as a status.
export function chatDetails(label: string, depth: number, tone = "", original?: string) {
  const plain = depth ? label.replace(/^　*└ /, "") : label
  const split = plain.lastIndexOf(" · ")
  const suffix = plain.slice(split + 3)
  // This suffix can also carry the chat's own outcome: "Stopped, helpers working".
  const helping = tone === "helpers"
  const appended = split >= 0 && (helping || statuses.includes(suffix)) &&
    (original === undefined || plain.slice(0, split) === original)
  const title = original ?? (appended ? plain.slice(0, split) : plain)
  const status = helping ? "Helpers working" : tone === "running" ? "Working" : tone === "needsYou" ? "Needs you" :
    tone === "result" ? "Unread" : appended ? suffix : ""
  return { title, status, ...(helping && appended && { note: suffix }) }
}

export type Chat = {
  id: string
  depth: number
  title: string
  status: string
}

export function groupChats<T extends Chat>(chats: T[]) {
  const trees: { lead: T; helpers: T[] }[] = []
  for (const chat of chats) {
    const parent = trees.at(-1)
    if (!parent || !chat.depth) trees.push({ lead: chat, helpers: [] })
    else parent.helpers.push(chat)
  }
  const order = [...priority, ""]
  return trees.map(({ lead, helpers }) => {
    const members = [lead, ...helpers]
    const strongest = priority.find(status => members.some(chat => chat.status === status)) ?? ""
    const waiting = members.find(chat => chat.status === "Needs you")
    return { lead, helpers, strongest, waiting }
  }).sort((a, b) => order.indexOf(a.strongest) - order.indexOf(b.strongest))
}

type Group = ReturnType<typeof groupChats>[number]

export function helperSummary({ helpers }: Group) {
  const working = helpers.filter(chat => chat.status === "Working").length
  const count = helpers.length + (helpers.length === 1 ? " helper" : " helpers")
  return working ? working + " of " + count + " working" : count
}

export function isExpanded(group: Group, choices: Map<string, boolean>, hasWaiting: boolean) {
  return choices.get(group.lead.id) ?? (!!group.waiting || (!hasWaiting && !!group.strongest))
}
