import { completed } from "./operation.js";

/** Retain work by source identity and the revision of its actual inputs.
 * Each key owns its resource. A revision may reuse it in place or supply a
 * replacement before the previous resource is released. */
export interface Retained<K extends symbol, Revision, Value> {
  get(key: K, revision: Revision, create: () => Value): Value;
  keep(keys: Iterable<K>): void;
  dispose(): void;
}

export function retained<K extends symbol, Revision, Value>(
  release: (value: Value) => undefined,
): Retained<K, Revision, Value> {
  const entries = new Map<K, { revision: Revision; value: Value }>();
  let live = true;

  // [LAW:single-enforcer] Synchronous release completion is enforced at one boundary.
  function releaseValue(value: Value) {
    completed(release(value));
  }

  // Detach the whole selection before a disposer can change the cache.
  function removeExcept(wanted: ReadonlySet<K>) {
    const removed: Value[] = [];
    for (const [key, entry] of entries)
      if (!wanted.has(key)) {
        entries.delete(key);
        removed.push(entry.value);
      }
    const errors: unknown[] = [];
    for (const value of removed) {
      try {
        releaseValue(value);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length)
      throw new AggregateError(errors, "retained resource cleanup failed");
  }
  return {
    get(key, revision, create) {
      if (!live) throw Error("retained resources disposed");
      const previous = entries.get(key);
      if (previous && Object.is(previous.revision, revision))
        return previous.value;
      const value = create();
      const current = entries.get(key);
      if (!live || current !== previous) {
        // A reentrant edit settled this key while the provider was working.
        // Only a fresh upload belongs to the abandoned request. A reused
        // handle was already released or is still owned by the newer entry.
        if (
          !(previous && Object.is(previous.value, value)) &&
          !(current && Object.is(current.value, value))
        )
          releaseValue(value);
        throw Error("retained resource superseded");
      }
      const replacement = { revision, value };
      entries.set(key, replacement);
      if (current && !Object.is(current.value, value))
        releaseValue(current.value);
      // Reentrant cleanup can retire or replace the just-created upload.
      if (entries.get(key) !== replacement)
        throw Error("retained resource superseded");
      return value;
    },
    keep(keys) {
      if (live) removeExcept(new Set(keys));
    },
    dispose() {
      if (!live) return;
      live = false;
      removeExcept(new Set());
    },
  };
}
