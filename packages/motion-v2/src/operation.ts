import type { Operation } from "./description.js";
import type { Declarations, Input } from "./requirements.js";

type Inputs<D extends Declarations, P> = {
  -readonly [J in keyof D]: Input<P, D[J]>;
};
export type Projection<D extends Declarations, P, I> = (
  ...values: Inputs<D, P>
) => I;

// [LAW:one-source-of-truth] Admission preserves declaration order and pairs
// each use with its reading. No provider object is needed during evaluation.
export function application<U, Args extends unknown[], I, O>(
  uses: readonly U[],
  operation: Operation<I, O>,
  project: (...args: Args) => I,
) {
  return (sample: (use: U) => () => unknown): O => {
    // Keep references to accepted values before any capture can edit them.
    const selected = uses.map(sample);
    const values = selected.map((capture) => capture()) as Args;
    return operation(project(...values));
  };
}
