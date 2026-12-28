import type { Evaluation, Local, Reading } from "./access.js";
import type { Operation } from "./description.js";
import type { Declarations, Use } from "./requirements.js";

type Key<D> = D extends { readonly role: infer K } ? K : D;
type Value<R> =
  R extends Local<infer Ref>
    ? Value<Ref>
    : R extends Reading<symbol, infer T>
      ? T
      : never;
// A dynamic key without an index signature makes no promise about the
// selected type. A tuple position and its decimal spelling are one key.
type Alias<K> = K extends number
  ? `${K}`
  : K extends `${infer N extends number}`
    ? N
    : never;
type Input<P, K> = P extends unknown
  ? K extends keyof P
    ? Value<P[K]>
    : [Alias<K>] extends [never]
      ? unknown
      : Alias<K> extends keyof P
        ? Value<P[Alias<K>]>
        : unknown
  : never;
type Inputs<D extends Declarations, P> = {
  -readonly [J in keyof D]: Input<P, Key<D[J]>>;
};
export type Projection<D extends Declarations, P, I> = (
  ...values: Inputs<D, P>
) => I;

// [LAW:one-source-of-truth] Admission preserves declaration order and pairs
// each use with its reading. No provider object is needed during evaluation.
export function application<W extends symbol, Args extends unknown[], I, O>(
  uses: ReadonlyArray<Use<W>>,
  operation: Operation<I, O>,
  project: (...args: Args) => I,
): Evaluation<W, O> {
  return (sample) => {
    // Keep references to accepted values before any capture can edit them.
    const selected = uses.map((use) => sample(use.reading));
    const values = selected.map((capture) => capture()) as Args;
    return operation(project(...values));
  };
}
