/** Group direct links within the supplied rows only. Missing parents create new roots. */
export function workingBranches<T extends { threadId: string }>(
  rows: readonly T[], parentOf: (id: string) => string | null | undefined,
) {
  const active = new Set(rows.map(row => row.threadId));
  const children = new Map<string, T[]>();
  const roots: T[] = [];
  for (const row of rows) {
    const parent = parentOf(row.threadId);
    if (!parent || !active.has(parent)) roots.push(row);
    else {
      const group = children.get(parent) ?? [];
      group.push(row);
      children.set(parent, group);
    }
  }
  return { roots, children };
}

/** Nest only direct, visible, running helpers. An absent parent reveals no label or branch. */
export function workingTree<T extends { threadId: string }>(
  rows: readonly T[], parentOf: (id: string) => string | null | undefined,
) {
  const { roots, children } = workingBranches(rows, parentOf);
  const result: { row: T; depth: number }[] = [];
  const seen = new Set<string>();
  function visit(row: T, depth: number) {
    if (seen.has(row.threadId)) return;
    seen.add(row.threadId);
    result.push({ row, depth });
    for (const child of children.get(row.threadId) ?? []) visit(child, depth + 1);
  }
  for (const root of roots) visit(root, 0);
  return result;
}
