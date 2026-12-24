/** Remembers what was made from two things for as long as both live, so the same question gives the same object. */
export function createOnce() {
  const made = new WeakMap<object, WeakMap<object, unknown>>();
  return <T>(a: object, b: object, make: () => T): T => {
    let own = made.get(a);
    if (!own) made.set(a, (own = new WeakMap()));
    if (!own.has(b)) own.set(b, make());
    return own.get(b) as T;
  };
}
