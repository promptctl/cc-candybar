import type { Reading, Reference, Stored, registry } from "./access.js";

export interface Writes<W extends symbol> {
  set<T>(target: Reference<W, T>, next: NoInfer<T>): undefined;
}

type Prepared = ReturnType<Stored<unknown>["prepare"]>;

// [LAW:one-source-of-truth] Each declared write keeps the pairing of the
// destination with its input. Only a prepared reading can enter validation.
export function writes<W extends symbol>(
  members: ReturnType<typeof registry<W>>,
  describe: (edit: Writes<W>) => undefined,
) {
  const assignments = new Map<
    Reading<W, unknown>,
    () => Prepared | undefined
  >();
  let duplicate: Reading<W, unknown> | undefined;
  let declaring = true;
  const commands: Writes<W> = {
    set(target, next) {
      if (!declaring) throw Error("edit already submitted");
      if (assignments.has(target)) duplicate = target;
      else assignments.set(target, () => members.value(target)?.prepare(next));
    },
  };
  try {
    describe(commands);
  } finally {
    declaring = false;
  }
  if (duplicate)
    return { cause: "conflicting writes", target: duplicate } as const;
  // No provider should start work on a group that already has a stale member.
  function inactive() {
    for (const target of assignments.keys())
      if (!members.value(target))
        return { cause: "inactive reference", target } as const;
    return undefined;
  }
  const unavailable = inactive();
  if (unavailable) return unavailable;
  const prepared = new Map<Reading<W, unknown>, Prepared>();
  for (const [target, prepare] of assignments) {
    const value = prepare();
    if (!value) return { cause: "inactive reference", target } as const;
    prepared.set(target, value);
  }
  // A later preparation can retire any earlier target.
  return inactive() ?? ({ prepared } as const);
}
