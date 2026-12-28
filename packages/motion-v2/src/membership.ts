import type { Operation, Subject } from "./description.js";

declare const scope: unique symbol;
declare const value: unique symbol;

declare const write: unique symbol;

// [LAW:types-are-the-program] A reader may ask for less information.
// Writing still requires the full type that was installed.
class Reading<W extends symbol, T> {
  declare private readonly admission: void;
  declare readonly [scope]: W;
  declare readonly [value]: T;
}
class Reference<W extends symbol, T> extends Reading<W, T> {
  declare readonly [write]: (input: T) => void;
}

export type { Reading, Reference };

export type Outcome<T> =
  | { readonly accepted: true; readonly result: T; readonly revision: number }
  | {
      readonly accepted: false;
      readonly target: object;
      readonly cause: "inactive reference";
      readonly revision: number;
    };

type Scalar = string | number | bigint | boolean | symbol | null | undefined;
type Capture<T> = [T] extends [Scalar] ? [] : [capture: Operation<T, T>];

// [LAW:locality-or-seam] The value owner controls copying. Its operation
// receives just the input, with no access to another admission's storage.
function hold<T>(initial: T, capture: Operation<T, T> = (value) => value) {
  let value = capture(initial);
  return {
    read: () => capture(value),
    write(next: T) {
      value = capture(next);
    },
  };
}
type Stored<T> = ReturnType<typeof hold<T>>;

// [LAW:single-enforcer] The scope distinguishes worlds statically. Actual authority
// is the exact reference enrolled in this world's current membership.
export function createWorld<W extends symbol>(_scope: W) {
  const members = new Map<object, unknown>();
  let revision = 0;

  function accepted<T>(result: T, at = revision): Outcome<T> {
    return { accepted: true, revision: at, result };
  }
  function resolve<T, R>(
    target: Reading<W, T>,
    use: (stored: Stored<T>) => Outcome<R>,
  ): Outcome<R> {
    // Only install pairs a reference with storage, for the same invariant T.
    const stored = members.get(target) as Stored<T> | undefined;
    if (!stored)
      return { accepted: false, target, revision, cause: "inactive reference" };
    return use(stored);
  }
  return {
    get revision() {
      return revision;
    },

    install<T>(
      description: Subject<symbol, { initial: T }>,
      ...policy: Capture<T>
    ) {
      const stored = hold(description.initial, policy[0]);
      const ref = new Reference<W, T>();
      Object.freeze(ref);
      members.set(ref, stored);
      revision++;
      return accepted(ref);
    },

    read<T>(target: Reading<W, T>) {
      const at = revision;
      return resolve(target, (stored) => accepted(stored.read(), at));
    },

    set<T>(target: Reference<W, T>, next: NoInfer<T>) {
      return resolve(target, (stored) => {
        stored.write(next);
        revision++;
        return accepted(undefined);
      });
    },
  };
}
