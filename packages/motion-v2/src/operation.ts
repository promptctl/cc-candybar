import type { Operation } from "./description.js";
import type { Declarations, Supplied } from "./requirements.js";
import type { Local, Reading } from "./access.js";
import type { InputAt } from "./input.js";

type Value<R> =
  R extends Local<infer Ref>
    ? Value<Ref>
    : R extends Reading<symbol, infer T> | InputAt<symbol, infer T>
      ? T
      : R extends undefined
        ? never
        : unknown;

type Inputs<D extends Declarations, P> = {
  -readonly [J in keyof D]: Value<Supplied<P, D[J]>>;
};
export type Projection<D extends Declarations, P, I> = (
  ...values: Inputs<D, P>
) => I;

// [LAW:one-source-of-truth] Admission preserves declaration order and pairs
// each use with its reading. No provider object is needed during evaluation.
export function projection<U, Args extends unknown[], I>(
  uses: readonly U[],
  project: (...args: Args) => I,
) {
  return (sample: (use: U) => () => unknown, check?: () => void): I => {
    // Keep references to accepted values before any capture can edit them.
    const selected = uses.map((use) => {
      check?.();
      return sample(use);
    });
    const values = selected.map((capture) => {
      check?.();
      return capture();
    }) as Args;
    check?.();
    const input = project(...values);
    check?.();
    return input;
  };
}

export function application<U, Args extends unknown[], I, O>(
  uses: readonly U[],
  operation: Operation<I, O>,
  project: (...args: Args) => I,
) {
  const input = projection(uses, project);
  return (sample: (use: U) => () => unknown, check?: () => void) =>
    operation(input(sample, check));
}
