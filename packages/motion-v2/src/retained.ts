/** Retain work by source identity and the revision of its actual inputs.
 * A replacement is created before the previous resource is released. */
export interface Retained<K extends symbol, Revision, Value> {
  get(key: K, revision: Revision, create: () => Value): Value;
  keep(keys: Iterable<K>): void;
  dispose(): void;
}

export function retained<K extends symbol, Revision, Value>(
  release: (value: Value) => void,
): Retained<K, Revision, Value> {
  const entries = new Map<K, { revision: Revision; value: Value }>();
  let live = true;
  function remove(key: K) {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    release(entry.value);
  }
  return {
    get(key, revision, create) {
      if (!live) throw Error("retained resources disposed");
      const previous = entries.get(key);
      if (previous && Object.is(previous.revision, revision))
        return previous.value;
      const value = create();
      if (!live) {
        release(value);
        throw Error("retained resources disposed");
      }
      // Creation may have changed the cache. Release the current owner once.
      const current = entries.get(key);
      entries.set(key, { revision, value });
      if (current) release(current.value);
      return value;
    },
    keep(keys) {
      if (!live) return;
      const wanted = new Set(keys);
      for (const key of entries.keys()) if (!wanted.has(key)) remove(key);
    },
    dispose() {
      if (!live) return;
      live = false;
      for (const key of entries.keys()) remove(key);
    },
  };
}
