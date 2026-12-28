import type {
  Admission,
  Query,
  Receiving,
  Reference,
  Outcome,
} from "./binding.js";
import type { Cursor } from "./observation.js";
import type { createWorld } from "./world.js";

export type Selected<W extends symbol, S> = Record<
  keyof S,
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
        ? Query<W, Id, Rebound<I, W>, Rebound<O, W>>
        : T extends Admission<symbol, infer Id, infer Data>
          ? Admission<W, Id, Rebound<Data, W>>
          : T extends Cursor<infer V>
            ? Cursor<V>
            : T;

// Queries can project a connection or one of its endpoints. Keep ordinary
// values (including call signatures and private fields) intact.
type Preserve<T, R> = T extends R ? T : R;
type Rebound<T, W extends symbol> = T extends Admission
  ? Fresh<T, W>
  : T extends object
    ? Preserve<T, { [K in keyof T]: Rebound<T[K], W> }>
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
