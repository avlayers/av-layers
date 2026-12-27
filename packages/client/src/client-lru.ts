/** Stores `value` at `key` as the most recently used and returns it; `map` keeps the `limit` most recently used. */
export function lruSet<K, V>(map: Map<K, V>, key: K, value: V, limit: number): V {
  if (!map.has(key) && map.size >= limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.delete(key);
  map.set(key, value);
  return value;
}
