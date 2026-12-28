import type { Local, Reading } from "./access.js";
import type { Scalar } from "./values.js";

type Source<W extends symbol, T> = Reading<W, T> | Local<Reading<W, T>>;
type Same<T> = (before: T, after: T) => boolean;

export const selection = Symbol.for("@promptctl/candymotion/selection");
export class InputAt<W extends symbol, T> {
  declare private readonly input: void;
  readonly [selection]: {
    source: Source<W, unknown>;
    select: (whole: unknown) => T;
    same: Same<unknown>;
  };
  constructor(
    readonly when: "accepted" | "current",
    data: InputAt<W, T>[typeof selection],
  ) {
    this[selection] = data;
    Object.freeze(this);
  }
}

// Source, projection and change meaning must agree on the type of value.
// A capture policy is a storage concern, independent of this contract.
function timed(when: "accepted" | "current") {
  function input<W extends symbol, T extends Scalar>(
    source: Source<W, T>,
  ): InputAt<W, T>;
  function input<W extends symbol, S, T extends Scalar>(
    source: Source<W, S>,
    select: (value: S) => T,
  ): InputAt<W, T>;
  function input<W extends symbol, S, T>(
    source: Source<W, S>,
    select: (value: S) => T,
    same: Same<T>,
  ): InputAt<W, T>;
  function input<W extends symbol, S, T>(
    source: Source<W, S>,
    select?: (value: S) => T,
    same: Same<T> = Object.is,
  ) {
    return new InputAt<W, T>(
      when,
      Object.freeze({
        source,
        select: (value: unknown) =>
          select ? select(value as S) : (value as T),
        same: (a: unknown, b: unknown) => same(a as T, b as T),
      }),
    );
  }
  return input;
}

export const accepted = timed("accepted");
export const current = timed("current");
