// One visit per identity. Coordinates are world metres in a single reading.
export type Visit<K> = (key: K, x: number, y: number) => void;
// Exclude promises while admitting ordinary inferred void methods.
export type Complete = void | undefined;
export interface Rows<K> {
  readonly visit: (read: Visit<K>) => Complete;
}
export type Positions<Id extends symbol> = Rows<Id>;

// Observe a rejected async provider's error. Its caller receives the
// synchronous refusal and discards the proposal.
export function completed(result: unknown) {
  if (result === undefined) return;
  void Promise.resolve(result).catch(() => undefined);
  throw TypeError("expected synchronous row operation");
}

export function traverse<K>(rows: Rows<K>, take: Visit<K>) {
  const seen = new Set<K>();
  let active = true;
  try {
    completed(
      rows.visit((key, x, y) => {
        if (!active) throw Error("finished traversal");
        // Even a provider that catches a failed read cannot finish this traversal.
        active = false;
        if (seen.has(key) || !Number.isFinite(x) || !Number.isFinite(y))
          throw Error("invalid position row");
        seen.add(key);
        take(key, x, y);
        active = true;
      }),
    );
    if (!active) throw Error("failed position traversal");
    return seen.size;
  } finally {
    active = false;
  }
}
