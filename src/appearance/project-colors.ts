// The accents meet at least 3:1 against white and a near-black sidebar.
// Text always uses BB's theme color; names remain available to screen readers.
export const projectColorPalette = [
  { name: "rose", label: "Rose", accent: "#ba5061" },
  { name: "copper", label: "Copper", accent: "#ac5e31" },
  { name: "gold", label: "Gold", accent: "#916d0d" },
  { name: "leaf", label: "Leaf", accent: "#3c804c" },
  { name: "teal", label: "Teal", accent: "#0e807a" },
  { name: "blue", label: "Blue", accent: "#3d76b0" },
  { name: "violet", label: "Violet", accent: "#8264ae" },
  { name: "orchid", label: "Orchid", accent: "#a85690" },
  { name: "slate", label: "Slate", accent: "#647488" },
] as const;

export type ProjectColorName = (typeof projectColorPalette)[number]["name"];
export type ProjectColor = {
  name: ProjectColorName;
  label: string;
  accent: string;
  surface: string;
  foreground: string;
  isOverride: boolean;
};

export type ProjectColorOverrides = Record<string, ProjectColorName>;

// BB section IDs and project IDs have separate domains. Keep existing project
// preference keys intact while giving folders a disjoint storage namespace.
export function sectionColorKey(sectionId: string): string {
  return `section:${sectionId}`;
}

export function automaticProjectColorName(projectId: string): ProjectColorName {
  let hash = 2166136261;
  for (let index = 0; index < projectId.length; index += 1) {
    hash ^= projectId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return projectColorPalette[(hash >>> 0) % projectColorPalette.length].name;
}

/**
 * Automatic colors for every project and folder, oldest first. Each one keeps
 * its usual color when nobody else has it; otherwise it takes the least-used
 * color, so a new project or folder gets a color that isn't already taken
 * while older ones keep theirs. Chosen colors count as taken.
 */
export function assignAutomaticColors(
  keysOldestFirst: readonly string[],
  overrides: ProjectColorOverrides = {},
): Record<string, ProjectColorName> {
  const uses = new Map<ProjectColorName, number>(projectColorPalette.map((color) => [color.name, 0]));
  const keys = [...new Set(keysOldestFirst)];
  for (const key of keys) {
    const chosen = Object.hasOwn(overrides, key) ? overrides[key] : undefined;
    if (chosen && uses.has(chosen)) uses.set(chosen, uses.get(chosen)! + 1);
  }
  const assigned: Record<string, ProjectColorName> = {};
  for (const key of keys) {
    if (Object.hasOwn(overrides, key)) continue;
    const preferred = automaticProjectColorName(key);
    const start = projectColorPalette.findIndex((color) => color.name === preferred);
    const fewest = Math.min(...uses.values());
    let name = preferred;
    for (let step = 0; step < projectColorPalette.length; step += 1) {
      const candidate = projectColorPalette[(start + step) % projectColorPalette.length].name;
      if (uses.get(candidate) === fewest) {
        name = candidate;
        break;
      }
    }
    assigned[key] = name;
    uses.set(name, uses.get(name)! + 1);
  }
  return assigned;
}

export function getProjectColor(
  projectId: string,
  overrides: ProjectColorOverrides = {},
  automatic: Readonly<Record<string, ProjectColorName>> = {},
): ProjectColor {
  const override = Object.hasOwn(overrides, projectId) ? overrides[projectId] : undefined;
  const automaticName = Object.hasOwn(automatic, projectId) ? automatic[projectId] : automaticProjectColorName(projectId);
  const chosen = projectColorPalette.find((color) => color.name === override)
    ?? projectColorPalette.find((color) => color.name === automaticName)!;
  return {
    ...chosen,
    surface: `color-mix(in srgb, ${chosen.accent} 12%, var(--sidebar))`,
    foreground: "var(--sidebar-foreground)",
    isOverride: chosen.name === override,
  };
}
