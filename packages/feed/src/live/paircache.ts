/** Caches the result for a pair of objects while both exist, so the same input gives the same object. */
export function createPairCache() {
  const made = new WeakMap<object, WeakMap<object, unknown>>();
  return <T>(a: object, b: object, make: () => T): T => {
    let own = made.get(a);
    if (!own) made.set(a, (own = new WeakMap()));
    if (!own.has(b)) own.set(b, make());
    return own.get(b) as T;
  };
}
