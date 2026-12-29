// [LAW:single-enforcer] One home's references to the daemon's shared entries (a
// repo, a pane, a plugin's session file, a directory set's scans): one reference per
// entry however often the home reads it (brandon-unfiled-3248.8ro6, step 1).
// An owner's period visits only referenced entries (src/utils/period.ts), so an
// entry the home stopped reading stops costing its refreshes. What the home
// references is what its latest declaration took (`declare`): an entry its request
// stopped naming is released by the declaration that no longer takes it, and
// a disposed home closes.
export type Release = () => void;

// What one declaration changed: the references it acquired and those it released,
// beside what its body answered.
export interface Declared<R> {
  readonly result: R;
  readonly acquired: number;
  readonly released: number;
}

// [LAW:single-enforcer] A poll can keep its active command sources and
// draw shared readings at new keys. Only activation has to wait for delivery.
export type CommandReferences =
  | References
  | "cached"
  | ((key: string) => References | "cached");

export function forKey(
  references: CommandReferences,
  key: string,
): References | "cached" {
  return typeof references === "function" ? references(key) : references;
}

export class References {
  deferNew(deferred: () => void): CommandReferences {
    return (key) => {
      if (this.references.has(key)) return this;
      deferred();
      return "cached";
    };
  }

  private readonly references = new Map<string, Release>();
  // The keys the declaration in progress has taken, and how many of them it
  // acquired.
  private declaring: { taken: Set<string>; acquired: number } | null = null;
  private closed = false;

  // `acquire` runs only for an entry this home does not reference.
  take(key: string, acquire: () => Release): void {
    // [LAW:no-silent-failure] A disposed home taking a reference would leak it: no
    // dispose is left to release it.
    if (this.closed) throw new Error(`reference acquired after close: ${key}`);
    this.declaring?.taken.add(key);
    if (this.references.has(key)) return;
    this.references.set(key, acquire());
    if (this.declaring !== null) this.declaring.acquired++;
  }

  // [LAW:no-ambient-temporal-coupling] One declaration: `body` takes every
  // reference the home's draws read, and each reference it did not take is released
  // once it returns, so the home references exactly what it declared. Returns what
  // the body answered, and how many references it acquired and released.
  declare<R>(body: () => R): Declared<R> {
    if (this.declaring !== null) throw new Error("declaration within one");
    const declaring = { taken: new Set<string>(), acquired: 0 };
    this.declaring = declaring;
    let result: R;
    try {
      result = body();
    } finally {
      this.declaring = null;
    }
    let released = 0;
    for (const [key, release] of this.references) {
      if (declaring.taken.has(key)) continue;
      this.references.delete(key);
      release();
      released++;
    }
    return { result, acquired: declaring.acquired, released };
  }

  // Releases every reference and refuses new ones: the home is gone.
  close(): number {
    this.closed = true;
    const count = this.references.size;
    for (const release of this.references.values()) release();
    this.references.clear();
    return count;
  }

  get size(): number {
    return this.references.size;
  }
}
