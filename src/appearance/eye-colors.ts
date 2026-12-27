export const EYE_COLOR_PRESETS = [
  { id: "black", label: "Black", color: "#1b181d" },
  { id: "white", label: "White glow", color: "#f4f5fb" },
  { id: "ice-blue", label: "Ice blue", color: "#7dd3fc" },
  { id: "mint", label: "Mint", color: "#a7f3d0" },
  { id: "amber", label: "Amber", color: "#fbbf24" },
  { id: "rose", label: "Rose", color: "#fb7185" },
  { id: "violet", label: "Violet", color: "#a78bfa" },
  { id: "red", label: "Red", color: "#ef4444" },
] as const;

export const EYE_COLOR_PATTERN = /^(black|white|ice-blue|mint|amber|rose|violet|red|#[0-9a-fA-F]{6})$/;

export function eyeColorHex(value: string | null | undefined): string | null {
  return EYE_COLOR_PRESETS.find((preset) => preset.id === value)?.color
    ?? (value && /^#[0-9a-f]{6}$/i.test(value) ? value : null);
}

function mix(hex: string, target: number, ratio: number) {
  return "#" + [1, 3, 5].map((offset) => {
    const channel = parseInt(hex.slice(offset, offset + 2), 16);
    return Math.round(channel + (target - channel) * ratio).toString(16).padStart(2, "0");
  }).join("");
}

const WHITE_SHADE = "#515e82";

export function eyePalette(value: string | null | undefined, autoLight: boolean) {
  const hex = eyeColorHex(value);
  if (!hex) return {
    base: autoLight ? "#f4f5fb" : "#1b181d",
    light: autoLight,
    center: autoLight ? "#ffffff" : "#4a3d52",
    mid: autoLight ? "#eef0f7" : "#1f1a24",
    edge: autoLight ? "#d6dbea" : "#0d0b10",
    catchlight: "#fff",
    shade: autoLight ? WHITE_SHADE : undefined,
    rim: undefined,
    glow: autoLight ? "drop-shadow(0 0 1.2px #ffffffaa)" : undefined,
  };
  const base = hex;
  const [r, g, b] = [1, 3, 5].map((offset) => {
    const channel = parseInt(base.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = r * 0.2126 + g * 0.7152 + b * 0.0722;
  const light = luminance > 0.48;
  const white = value === "white";
  const black = value === "black";
  return {
    base,
    light,
    center: black ? "#4a3d52" : mix(base, 255, 0.45),
    mid: black ? "#1f1a24" : base,
    edge: black ? "#0d0b10" : mix(base, 0, white ? 0.12 : 0.32),
    catchlight: "#ffffff",
    // White reflections fall below 3:1 against fills above this luminance.
    shade: luminance > 0.3 ? (white ? WHITE_SHADE : mix(base, 0, 0.56)) : undefined,
    rim: light ? mix(base, 0, 0.55) : mix(base, 0, 0.32),
    glow: white ? "drop-shadow(0 0 1.2px #ffffffaa)" : undefined,
  };
}
