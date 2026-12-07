// A map whose insertion order is recency, oldest first.
// [LAW:one-source-of-truth] The move to the newest end and the bound by
// count, for each cache that drops what was used longest ago.

// A write: the key's value goes to the newest end, or a null value drops it.
// False when nothing changed: a drop of a key it does not hold.
export function putNewest<K, V>(
  map: Map<K, V>,
  key: K,
  value: V | null,
): boolean {
  const dropped = map.delete(key);
  if (value === null) return dropped;
  map.set(key, value);
  return true;
}

// The bound: the oldest entries leave until the map holds `max`. Answers each
// that left, oldest first, for its owner to retire.
export function evictedPast<K>(
  map: Pick<Map<K, unknown>, "size" | "keys" | "delete">,
  max: number,
): K[] {
  const evicted: K[] = [];
  for (const oldest of map.keys()) {
    if (map.size <= max) break;
    map.delete(oldest);
    evicted.push(oldest);
  }
  return evicted;
}
