import type { Operation, Subject } from "./description.js";

declare const scope: unique symbol;
declare const authority: unique symbol;

// [LAW:types-are-the-program] An issued reference can be passed with only
// the authority needed by its recipient. Resolution preserves that restriction.
class Access<W extends symbol, Use> {
  declare private readonly admission: void;
  declare readonly [scope]: W;
  declare readonly [authority]: Use;
}

interface Read<T> {
  readonly read: () => T;
}
interface Retire {
  readonly retire: () => void;
}
interface Stored<T> extends Read<T> {
  readonly prepare: (next: T) => () => void;
}

// A provider resolves the member at use time, including after relocation.
// Preparation leaves live data alone. Publish and retire complete synchronously.
export type Location<T> = Stored<T> & Retire;

export type Reading<W extends symbol, T> = Access<W, Read<T>>;
export type Lifetime<W extends symbol> = Access<W, Retire>;
export type Reference<W extends symbol, T> = Access<W, Location<T>>;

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

// [LAW:single-enforcer] The scope distinguishes worlds statically. Actual authority
// is the exact reference enrolled in this world's current membership.
export function createWorld<W extends symbol>(_scope: W) {
  const members = new Map<object, unknown>();
  let revision = 0;

  function accepted<T>(result: T, at = revision): Outcome<T> {
    return { accepted: true, revision: at, result };
  }
  function resolve<Use, R>(
    target: Access<W, Use>,
    use: (stored: Use) => Outcome<R>,
  ): Outcome<R> {
    // Only enroll pairs an issued reference with the capabilities it supplies.
    const stored = members.get(target) as Use | undefined;
    if (!stored)
      return { accepted: false, target, revision, cause: "inactive reference" };
    return use(stored);
  }
  function enroll<T>(stored: Stored<T>, retire?: () => void) {
    const ref = new Access<W, Location<T>>();
    Object.freeze(ref);
    const entry: Location<T> = {
      read: () => stored.read(),
      prepare: (next) => stored.prepare(next),
      retire() {
        members.delete(ref);
        retire?.();
      },
    };
    members.set(ref, entry);
    return ref;
  }

  function commit<T>(result: T) {
    revision++;
    return accepted(result);
  }

  // [LAW:single-enforcer] The target must still be live after a provider
  // prepares its data. A callback can have retired it in the meantime.
  function change<Use, R>(
    target: Access<W, Use>,
    prepare: (stored: Use) => () => R,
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

    admit<T>(allocate: () => Location<T>) {
      const location = allocate();
      return commit(enroll(location, () => location.retire()));
    },

    read<T>(target: Reading<W, T>) {
      const at = revision;
      return resolve(target, (stored) => accepted(stored.read(), at));
    },

    set<T>(target: Reference<W, T>, next: NoInfer<T>) {
      return change(target, (stored) => stored.prepare(next));
    },

    withdraw(target: Lifetime<W>) {
      return resolve(target, (member) => {
        member.retire();
        return commit(undefined);
      });
    },

    replace<U>(
      target: Lifetime<W>,
      replacement: Description<U>,
      ...policy: Capture<U>
    ) {
      return change(target, (member) => {
        const prepared = hold(replacement.initial, policy[0]);
        return () => {
          member.retire();
          return enroll(prepared);
        };
      });
    },
  };
}
