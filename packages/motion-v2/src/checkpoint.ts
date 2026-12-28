import {
  Admission,
  Query,
  Receiving,
  Reference,
  type Outcome,
} from "./binding.js";
import type { Cursor } from "./observation.js";
import type { createWorld } from "./world.js";

export type Selected<W extends symbol> = Record<
  PropertyKey,
  Admission<W> | Cursor<unknown>
>;

// [LAW:types-are-the-program] Retag the admitted capabilities, including
// the bindings read through a connection. Plain stored values keep their type.
type Fresh<T, W extends symbol> =
  T extends Receiving<symbol, infer Id, infer V, infer Unit>
    ? Receiving<W, Id, V, Unit>
    : T extends Reference<symbol, infer Id, infer V>
      ? Reference<W, Id, V>
      : T extends Query<symbol, infer Id, infer I, infer O>
        ? Query<W, Id, I, O>
        : T extends Admission<symbol, infer Id, infer Data>
          ? Admission<W, Id, Data extends object ? Bindings<Data, W> : Data>
          : T extends Cursor<infer V>
            ? Cursor<V>
            : T;
export type Bindings<S, W extends symbol> = {
  readonly [K in keyof S]: Fresh<S[K], W>;
};

export interface Branch<W extends symbol, S> {
  readonly world: ReturnType<typeof createWorld<W>>;
  readonly bindings: Bindings<S, W>;
}

export class Checkpoint<S> {
  readonly guarantee = "exact";
  constructor(
    readonly restore: <W extends symbol>(scope: W) => Outcome<Branch<W, S>>,
  ) {}
}

// [LAW:one-source-of-truth] References name admissions, including distinct
// installations of a shared definition and tombstones in unread records.
export function identities(instance: symbol) {
  const issued = new Map<Admission, Admission>();
  return (ref: Admission): Admission => {
    const prior = issued.get(ref);
    if (prior) return prior;
    const next =
      ref instanceof Query
        ? new Query(instance, ref.id, ref.operation)
        : ref instanceof Receiving
          ? new Receiving(instance, ref.id)
          : ref instanceof Reference
            ? new Reference(instance, ref.id)
            : new Admission(instance, ref.id);
    issued.set(ref, next);
    return next;
  };
}
