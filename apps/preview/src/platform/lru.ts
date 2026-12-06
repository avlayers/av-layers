/** Stores `value` at `key` as the most recently used; the Map keeps the `max` most recently used, in use order. */
export function lruSet<K, V>(cache: Map<K, V>, key: K, value: V, max: number): void {
  cache.delete(key);
  if (cache.size >= max) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
}

/** `cache`'s value for `key`, built on a miss (see `lruSet`). */
export function lruGet<K, V>(cache: Map<K, V>, key: K, max: number, build: () => V): V {
  const value = cache.has(key) ? cache.get(key)! : build();
  lruSet(cache, key, value, max);
  return value;
}
