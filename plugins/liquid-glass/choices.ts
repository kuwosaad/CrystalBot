// Keys are persistent BB settings and the public names of the paint switches.
export const choices = {
  sidebar: "Sidebar background",
  chief: "Selected Chief",
  bot: "Selected bot",
  tools: "Search and sidebar menu",
  pickers: "Thread buttons",
  header: "Chat header",
  pill: "Bot name",
  helpers: "Bot name with helpers",
  composer: "Message box",
  notice: "Busy notices",
  profile: "Settings panels",
  history: "Chat history",
  newChat: "New chat",
  harness: "Harness choices",
  drawer: "Sidebar over wallpaper",
  messages: "My messages",
  replies: "Bot replies",
  activity: "Activity cards",
  results: "Result cards",
  live: "Live activity",
  labels: "Chat labels and actions",
  scroll: "Scroll buttons",
  sample: "Wallpaper preview",
  sheet: "Wallpaper controls",
  blur: "Frosted blur",
  edges: "Edge highlights",
  colour: "Colour boost",
  lens: "Lens distortion",
  reflections: "Moving reflections",
} as const;

export type Choice = keyof typeof choices;
export const keys = Object.keys(choices) as Choice[];

export function enabledChoices(values: Record<string, unknown>) {
  return keys.filter(key => {
    if (values[key] !== true) return false;
    if (key === "results") return values.replies === true;
    if (key === "reflections") return values.lens === true && values.edges === true;
    return true;
  });
}
