import type { Operation } from "./description.js";
import type { Declarations, Supplied } from "./requirements.js";
import type { Local, Reading } from "./access.js";
import type { InputAt } from "./input.js";

type Value<R> =
  R extends Local<infer Ref>
    ? Value<Ref>
    : R extends Reading<infer _W, infer T> | InputAt<infer _W, infer T>
      ? T
      : R extends undefined
        ? never
        : unknown;

export type Inputs<D extends Declarations | readonly [], P> = {
  -readonly [J in keyof D]: Value<Supplied<P, D[J]>>;
};
export type Projection<D extends Declarations | readonly [], P, I> = (
  ...values: Inputs<D, P>
) => I;

// Discard a proposal that cannot be completed in this call. Observe a
// rejected async provider's error even though it cannot publish a result.
export function completed(result: unknown) {
  if (result === undefined) return;
  void Promise.resolve(result).catch(() => undefined);
  throw TypeError("expected synchronous completion");
}

// Observe an invalid reply if it is a real promise, including across
// realms. A synchronous malformed reply retains its own failure.
export function observeRejectedPromise(result: unknown) {
  try {
    Promise.prototype.then.call(result).catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

// [LAW:one-source-of-truth] Admission preserves declaration order and pairs
// each use with its reading. No provider object is needed during evaluation.
export function readings<U, Args extends unknown[]>(uses: readonly U[]) {
  return (sample: (use: U) => () => unknown, check?: () => void): Args => {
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
    return values;
  };
}
export function projection<U, Args extends unknown[], I>(
  uses: readonly U[],
  project: (...args: Args) => I,
) {
  const select = readings<U, Args>(uses);
  return (sample: (use: U) => () => unknown, check?: () => void): I => {
    const input = project(...select(sample, check));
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
