/** Maps `items` with at most `concurrency` in flight. On failure stops admitting work, drains every admitted operation, then throws. */
export async function runConcurrent<T, R = void>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length), iterator = items.entries();
  let failed = false, failure: unknown;
  const worker = async (): Promise<void> => {
    for (const [index, item] of iterator) {
      if (failed) return;
      try { results[index] = await fn(item); }
      catch (error) { if (!failed) { failed = true; failure = error; } return; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  if (failed) throw failure;
  return results;
}
