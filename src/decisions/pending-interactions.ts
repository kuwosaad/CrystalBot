/**
 * Whether a `threads.interactions.list` result has a question or approval still
 * waiting. The list also holds answered ones; an item without a readable status
 * counts as waiting so an unknown shape never lets a change slip past.
 */
export function countPendingInteractions(list: unknown): number {
  if (!Array.isArray(list)) return 0;
  return list.filter((item) => {
    const status = typeof item === "object" && item !== null ? (item as { status?: unknown }).status : undefined;
    return typeof status !== "string" || status === "pending";
  }).length;
}
