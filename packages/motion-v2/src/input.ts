import { attempt } from "./provision.js";
import type { Local, Reading } from "./access.js";
import type { Scalar } from "./values.js";

type Source<W extends symbol, T> = Reading<W, T> | Local<Reading<W, T>>;
type Same<T> = (before: T, after: T) => boolean;

export const selection = Symbol.for("@promptctl/candymotion/selection");
export class InputAt<
  W extends symbol,
  T,
  When extends "accepted" | "current" = "accepted" | "current",
> {
  declare private readonly input: void;
  readonly [selection]: {
    source: Source<W, unknown>;
    select: (whole: unknown) => T;
    same: Same<unknown>;
  };
  constructor(
    readonly when: When,
    data: InputAt<W, T>[typeof selection],
  ) {
    this[selection] = data;
    Object.freeze(this);
  }
}

// Source, projection and change meaning must agree on the type of value.
// A capture policy is a storage concern, independent of this contract.
function timed<When extends "accepted" | "current">(when: When) {
  function input<W extends symbol, T extends Scalar>(
    source: Source<W, T>,
  ): InputAt<W, T, When>;
  function input<W extends symbol, S, T extends Scalar>(
    source: Source<W, S>,
    select: (value: S) => T,
  ): InputAt<W, T, When>;
  function input<W extends symbol, S, T>(
    source: Source<W, S>,
    select: (value: S) => T,
    same: Same<T>,
  ): InputAt<W, T, When>;
  function input<W extends symbol, S, T>(
    source: Source<W, S>,
    select?: (value: S) => T,
    same: Same<T> = Object.is,
  ) {
    return new InputAt<W, T, When>(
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

// The input owns both the projection and its meaning of a change. Only
// the installing scope can resolve a local name to its real reading.
export function resolveInput<W extends symbol>(
  input: InputAt<W, unknown>,
  resolve: (source: Source<W, unknown>) => Reading<W, unknown> | undefined,
  get: <S, K extends keyof S>(object: S, key: K) => S[K] = (object, key) =>
    object[key],
) {
  const parts = get(input, selection);
  if (!parts) return undefined;
  const reading = resolve(get(parts, "source"));
  return (
    reading && {
      reading,
      when: get(input, "when"),
      select: get(parts, "select"),
      same: get(parts, "same"),
    }
  );
}

// Both timings compare selected domain values. Capture through the storage
// owner, separately from any copy handed to application code.
export function differs(
  input: {
    reading: object;
    owner: object;
    select: (value: unknown) => unknown;
    same: Same<unknown>;
  },
  before: (() => unknown) | { readonly selected: unknown },
  after: () => unknown,
  check?: () => void,
) {
  const sample = (read: () => unknown) => {
    const value = attempt(input.reading, read);
    check?.();
    const selected = attempt(input.owner, () => input.select(value));
    check?.();
    return selected;
  };
  const a = typeof before === "function" ? sample(before) : before.selected,
    b = sample(after);
  return !attempt(input.owner, () => input.same(a, b));
}
