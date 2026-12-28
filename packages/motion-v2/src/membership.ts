import type { Operation, Subject } from "./description.js";

declare const scope: unique symbol;
declare const value: unique symbol;
declare const write: unique symbol;
declare const retire: unique symbol;

// [LAW:types-are-the-program] A reader may ask for less information.
// Writing still requires the full type that was installed.
class Reading<W extends symbol, T> {
  declare private readonly admission: void;
  declare readonly [scope]: W;
  declare readonly [value]: T;
}
export interface Lifetime<W extends symbol> extends Reading<W, unknown> {
  readonly [retire]: true;
}

class Reference<W extends symbol, T>
  extends Reading<W, T>
  implements Lifetime<W>
{
  declare readonly [retire]: true;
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
type Description<T> = Subject<symbol, { initial: T }>;
type Capture<T> = [T] extends [Scalar] ? [] : [capture: Operation<T, T>];

// [LAW:locality-or-seam] The value owner controls copying. Its operation
// receives just the input, with no access to another admission's storage.
function hold<T>(initial: T, capture: Operation<T, T> = (value) => value) {
  let value = capture(initial);
  return {
    read: () => capture(value),
    prepare(next: T) {
      const captured = capture(next);
      return () => {
        value = captured;
      };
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
    // Only enroll pairs a reference with storage, for the same invariant T.
    const stored = members.get(target) as Stored<T> | undefined;
    if (!stored)
      return { accepted: false, target, revision, cause: "inactive reference" };
    return use(stored);
  }
  function enroll<T>(stored: Stored<T>) {
    const ref = new Reference<W, T>();
    Object.freeze(ref);
    members.set(ref, stored);
    return ref;
  }

  function commit<T>(result: T) {
    revision++;
    return accepted(result);
  }

  // [LAW:single-enforcer] The target must still be live after a provider
  // prepares its data. A callback can have retired it in the meantime.
  function change<T, R>(
    target: Lifetime<W> & Reading<W, T>,
    prepare: (stored: Stored<T>) => () => R,
  ) {
    return resolve(target, (stored) => {
      const publish = prepare(stored);
      return resolve(target, () => commit(publish()));
    });
  }

  return {
    get revision() {
      return revision;
    },

    install<T>(description: Description<T>, ...policy: Capture<T>) {
      return commit(enroll(hold(description.initial, policy[0])));
    },

    read<T>(target: Reading<W, T>) {
      const at = revision;
      return resolve(target, (stored) => accepted(stored.read(), at));
    },

    set<T>(target: Reference<W, T>, next: NoInfer<T>) {
      return change(target, (stored) => stored.prepare(next));
    },

    withdraw(target: Lifetime<W>) {
      return resolve(target, () => {
        members.delete(target);
        return commit(undefined);
      });
    },

    replace<U>(
      target: Lifetime<W>,
      replacement: Description<U>,
      ...policy: Capture<U>
    ) {
      return change(target, () => {
        const prepared = hold(replacement.initial, policy[0]);
        return () => {
          members.delete(target);
          return enroll(prepared);
        };
      });
    },
  };
}
