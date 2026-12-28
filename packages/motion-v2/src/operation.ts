import type { Evaluation } from "./access.js";
import type { Operation } from "./description.js";
import type { Declarations, Use, Input } from "./requirements.js";

type Inputs<D extends Declarations, P> = {
  -readonly [J in keyof D]: Input<P, D[J]>;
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
