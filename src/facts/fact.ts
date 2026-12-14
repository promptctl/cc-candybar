import { compareStructural } from "mobx";
import type { Instant } from "../utils/instant";
import {
  PENDING,
  type Outcome,
  type Pending,
  type Reading,
} from "../utils/outcome";

// [LAW:types-are-the-program] One answer to one question, as a facts document
// carries it: not answered yet, or what the read found and when this answer
// first differed from the one before it. The arms are a `Reading` of
// src/utils/outcome.ts with an instant on each answered arm, so a fact is the
// owners' stored value plus a time and nothing else. `at` is the instant of
// the change, not of the read: a read that found the same thing moves nothing.
// `failedAt` is the phase that failed; `at` is when.
export type Answered<T> = Outcome<T> & { readonly at: Instant };
export type Fact<T> = Pending | Answered<T>;

// [LAW:types-are-the-program] What survives `JSON.stringify` and `JSON.parse`
// as itself. A value type that cannot (a Map becomes `{}`, a Promise `{}`, a
// Date a string) maps to `never`, so `AssertWire` refuses it at compile time
// instead of a test finding it later.
type Unwireable =
  | ((...args: never[]) => unknown)
  | ReadonlyMap<unknown, unknown>
  | ReadonlySet<unknown>
  | PromiseLike<unknown>
  | Date;

export type Wire<T> = T extends string | number | boolean | null
  ? T
  : T extends Unwireable
    ? never
    : T extends ReadonlyArray<infer U>
      ? ReadonlyArray<Wire<U>>
      : T extends object
        ? { readonly [K in keyof T]: Wire<T[K]> }
        : never;

// `true` when T is its own wire form, `never` when it is not: a constant typed
// `AssertWire<T>` and set to `true` is the compile error that names the type.
export type AssertWire<T> = [T] extends [Wire<T>] ? true : never;

// [LAW:single-enforcer] The one definition of `at`: the instant this answer
// first differed from the one before it. An equal outcome (by structure, `at`
// excluded) keeps the prior fact whole, instant included; anything else takes
// `at`. The facts document's assembly calls it once per field against the
// document it replaces, so no owner stores a time and an equal rescan wakes
// nobody. A pending reading comes out as the plain `Pending`, never carrying
// the landing a waiter holds.
export function restamp<T>(
  prior: Fact<T> | undefined,
  next: Reading<T>,
  at: Instant,
): Fact<T> {
  if (next.kind === "pending") return PENDING;
  if (prior !== undefined && prior.kind !== "pending") {
    const { at: _at, ...held } = prior;
    if (compareStructural(held, next)) return prior;
  }
  return { ...next, at };
}
