import { AVATAR_COLOR_OPTIONS, paletteForAgent } from "../appearance/avatar-motion";

// Keep old saved colours selectable without changing their shell colour.
export const BOT_COLOR_OPTIONS = [
  ...AVATAR_COLOR_OPTIONS,
  ...["rose", "gold", "leaf", "blue", "violet", "emerald"].map((id) => ({
    id, label: id[0].toUpperCase() + id.slice(1), swatch: paletteForAgent("", false, id).mid,
  })),
];

export function botColorChoices(current: string | null) {
  return BOT_COLOR_OPTIONS.filter((option, index) => index < AVATAR_COLOR_OPTIONS.length || option.id === current);
}

export function botColorIcon(color: string | null | undefined) {
  return BOT_COLOR_OPTIONS.some((option) => option.id === color) ? `rtp-role-dot-${color}` : "rtp-role-dot";
}
