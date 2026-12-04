/** `cache`'s value for `key`, built on a miss; the Map keeps the `max` most recently used, in use order. */
export function lruGet<K, V>(cache: Map<K, V>, key: K, max: number, build: () => V): V {
  let value = cache.get(key);
  if (value !== undefined) cache.delete(key);
  else {
    value = build();
    if (cache.size >= max) cache.delete(cache.keys().next().value!);
  }
  cache.set(key, value);
  return value;
}
