/** Stretches of neighbours that belong together. */
export interface Run<T> {
  readonly from: number;
  readonly to: number;
  /** The first of them; it speaks for all. */
  readonly first: T;
}
/** Runs of neighbours with the same key, in their order. */
export function runsOf<T>(items: readonly T[], key: (item: T) => unknown): readonly Run<T>[] {
  const starts = items.flatMap((item, i) => (i > 0 && key(items[i - 1]!) === key(item) ? [] : [i]));
  return starts.map((from, n) => ({ from, to: (starts[n + 1] ?? items.length) - 1, first: items[from]! }));
}
