/** Models offered by name in the Chief CLI, plus friendly labels for every model shown in the UI. */
export const MODEL_TARGETS = [
  { id: "claude-opus", label: "Claude Opus 5.5", providerId: "claude-code", model: "claude-opus-5-5" },
  { id: "claude-fable", label: "Claude Fable 5.2", providerId: "claude-code", model: "claude-fable-5-2" },
  { id: "gpt-sol", label: "GPT-6.1 Sol", providerId: "codex", model: "gpt-6.1-sol" },
  { id: "gemini-neon", label: "Gemini 4 Neon", providerId: "acp-codex-gemini", model: "gemini-4-neon" },
] as const;
export type ModelTargetId = (typeof MODEL_TARGETS)[number]["id"];

export const MODEL_LABELS: Record<string, string> = {
  "claude-haiku-5-5": "Claude Haiku 5.5",
  "claude-sonnet-5-5": "Claude Sonnet 5.5",
  "gpt-6.3-astra": "GPT-6.3 Astra",
  "gpt-6.1-sol": "GPT-6.1 Sol",
  "gpt-6.2-sol": "GPT-6.2 Sol",
  "gpt-6.2-astra": "GPT-6.2 Astra",
  "gpt-6.1-terra": "GPT-6.1 Terra",
};
export const PROVIDER_LABELS: Record<string, string> = { "claude-code": "Claude", codex: "Codex", "acp-codex-gemini": "Gemini" };

/** A friendly model name for dividers and the switch line. */
export function labelFor(providerId: string | null | undefined, model: string | null | undefined): string {
  return MODEL_TARGETS.find((target) => target.model === model)?.label
    ?? (model ? MODEL_LABELS[model.replace(/^openai-codex\//, "")] ?? model : null)
    ?? (providerId ? PROVIDER_LABELS[providerId] ?? providerId : null)
    ?? "another model";
}
