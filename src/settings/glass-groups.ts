import type { Choice } from "../../plugins/liquid-glass/choices";

export const glassGroups = [
  { title: "Sidebar", controls: {
    sidebar: "Give the bot sidebar a frosted background.",
    chief: "Highlight Chief with Glass when selected.",
    bot: "Highlight the selected bot with Glass.",
    tools: "Add Glass to sidebar search and its menu.",
    pickers: "Add Glass to buttons that open a bot’s threads.",
    drawer: "Let wallpaper show through the expanded sidebar and Focus dock.",
  } },
  { title: "Chat and activity", controls: {
    header: "Add Glass to the chat header.",
    pill: "Add Glass behind the bot’s name above a chat.",
    helpers: "Add Glass behind the bot’s name and helper count.",
    composer: "Add Glass behind the box where you write messages.",
    notice: "Add Glass to notices shown while a bot works.",
    messages: "Let wallpaper show through your messages.",
    replies: "Let wallpaper show through bot replies.",
    activity: "Add Glass to cards that show a bot’s work.",
    results: "Add Glass to result cards inside bot replies.",
    live: "Add Glass to the running activity panel.",
    labels: "Add Glass behind labels and actions in a chat.",
    scroll: "Add Glass to buttons for jumping through a chat.",
  } },
  { title: "Bot pages and wallpaper", controls: {
    profile: "Add Glass behind CrystalBot settings and individual Bot settings.",
    history: "Add Glass behind a bot’s chat history.",
    newChat: "Add Glass to a bot’s new chat page.",
    harness: "Add Glass behind the provider choices for a chat.",
    sample: "Show Glass in the wallpaper preview.",
    sheet: "Add Glass behind the wallpaper controls.",
  } },
  { title: "Glass effects", controls: {
    blur: "Soften what shows through enabled Glass surfaces.",
    edges: "Add a bright rim around enabled Glass surfaces.",
    colour: "Bring out colour behind enabled Glass surfaces.",
    lens: "Bend the wallpaper through Glass where supported.",
    reflections: "Move light on the Glass when animations are on.",
  } },
] satisfies { title: string; controls: Partial<Record<Choice, string>> }[];

export const glassDependencies: Partial<Record<Choice, readonly Choice[]>> = {
  results: ["replies"],
  reflections: ["lens", "edges"],
};
