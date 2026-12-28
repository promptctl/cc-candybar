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
// Numeric tuple positions and their decimal property names select the same input.
type At<P, K> = P extends unknown
  ? K extends keyof P
    ? P[K]
    : K extends number
      ? P[`${K}` & keyof P]
      : K extends `${infer N extends number}`
        ? P[N & keyof P]
        : never
  : never;
type Inputs<D extends Declarations, P> = {
  -readonly [J in keyof D]: Value<At<P, Key<D[J]>>>;
};
export type Projection<D extends Declarations, P, I> = (
  ...values: Inputs<D, P>
) => I;

// [LAW:one-source-of-truth] Admission preserves declaration order and pairs
// each use with its reading. No provider object is needed during evaluation.
export function application<W extends symbol, D extends Declarations, P, I, O>(
  uses: readonly Use<W>[],
  operation: Operation<I, O>,
  project: Projection<D, P, I>,
): Evaluation<W, O> {
  return (sample) => {
    const values = uses.map((use) => sample(use.reading)) as Inputs<D, P>;
    return operation(project(...values));
  };
}
