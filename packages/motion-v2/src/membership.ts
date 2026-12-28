import { requirements, select } from "./requirements.js";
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
  readonly retire: () => undefined;
}
interface Stored<T> extends Read<T> {
  readonly prepare: (next: T) => () => undefined;
}

// A provider resolves the member at use time, including after relocation.
// Preparation leaves live data alone. Publish and retire complete synchronously.
export type Location<T> = Stored<T> & Retire;

export type Reading<W extends symbol, T> = Access<W, Read<T>>;
export type Lifetime<W extends symbol> = Access<W, Retire>;
export type Reference<W extends symbol, T> = Access<W, Location<T>>;

type Busy = "publication in progress" | "provider read in progress";

export type Outcome<T> =
  | { readonly accepted: true; readonly result: T; readonly revision: number }
  | {
      readonly accepted: false;
      readonly target: object;
      readonly cause: "inactive reference" | Busy;
      readonly revision: number;
    }
  | {
      readonly accepted: false;
      readonly target: object;
      readonly role: PropertyKey;
      readonly cause:
        | "missing endpoint"
        | "inactive endpoint"
        | "required endpoint"
        | "duplicate role";
      readonly revision: number;
    };

type Scalar = string | number | bigint | boolean | symbol | null | undefined;
type Description<T> = Subject<symbol, { initial: T }>;
type Capture<T> = [T] extends [Scalar] ? [] : [capture: Operation<T, T>];

// [LAW:locality-or-seam] The value owner controls copying. Its operation
// receives just the input, with no access to another admission's storage.
function hold<T>(
  initial: T,
  capture: Operation<T, T> = (value) => value,
): Stored<T> {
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
  const members = new Map<object, Retire>();
  const required = requirements<Reading<W, unknown>>();
  let revision = 0;
  let busy: Busy | undefined;

  function exclusive<T>(cause: Busy, perform: () => T): T {
    busy = cause;
    try {
      return perform();
    } finally {
      busy = undefined;
    }
  }

  function access<T>(target: object, use: () => Outcome<T>): Outcome<T> {
    if (busy)
      return {
        accepted: false,
        target,
        revision,
        cause: busy,
      };
    return use();
  }

  function accepted<T>(result: T, at = revision): Outcome<T> {
    return { accepted: true, revision: at, result };
  }
  function resolve<Use, R>(
    target: Access<W, Use>,
    use: (stored: Use) => Outcome<R>,
  ): Outcome<R> {
    // Only enroll pairs an issued reference with the capabilities it supplies.
    return access<R>(target, () => {
      const stored = members.get(target) as (Use & Retire) | undefined;
      if (!stored)
        return {
          accepted: false,
          target,
          revision,
          cause: "inactive reference",
        };
      return use(stored);
    });
  }
  function issue<Use extends Retire>(use: Use) {
    const ref = new Access<W, Use>();
    Object.freeze(ref);
    members.set(ref, use);
    return ref;
  }
  function enroll<T>(
    stored: Stored<T>,
    retire: () => undefined = () => undefined,
  ): Reference<W, T> {
    return issue<Location<T>>({
      read: stored.read,
      prepare: stored.prepare,
      retire,
    });
  }
  function releasable<R>(
    target: Lifetime<W>,
    next: (member: Retire) => Outcome<R>,
  ): Outcome<R> {
    return resolve(target, (member) => {
      const use = required.first(target);
      if (use)
        return {
          accepted: false,
          target,
          role: use.role,
          cause: "required endpoint",
          revision,
        };
      return next(member);
    });
  }

  function retire<R>(target: Lifetime<W>, next: () => R): Outcome<R> {
    return releasable(target, (member) => {
      return commit(() => {
        members.delete(target);
        member.retire();
        return next();
      });
    });
  }

  // [LAW:single-enforcer] A provider may trigger edits during preparation.
  // A published change must become visible as one complete revision.
  function commit<T>(publish: () => T) {
    return exclusive("publication in progress", () => {
      const result = publish();
      revision++;
      return accepted(result);
    });
  }

  // [LAW:single-enforcer] The target must still be live after a provider
  // prepares its data. A callback can have retired it in the meantime.
  function change<Use, R>(
    target: Access<W, Use>,
    prepare: (stored: Use) => () => R,
  ) {
    return resolve(target, (stored) => {
      const publish = prepare(stored);
      return resolve(target, () => commit(publish));
    });
  }

  return {
    get revision() {
      return revision;
    },

    install<T>(description: Description<T>, ...policy: Capture<T>) {
      return access(description, () => {
        const prepared = hold(description.initial, policy[0]);
        return commit(() => enroll(prepared));
      });
    },

    admit<T>(allocate: () => Location<T>) {
      return access(allocate, () =>
        commit(() => {
          const location = allocate();
          return enroll<T>(
            {
              read: () =>
                exclusive("provider read in progress", () => location.read()),
              prepare: (next) => location.prepare(next),
            },
            () => location.retire(),
          );
        }),
      );
    },

    read<T>(target: Reading<W, T>) {
      const at = revision;
      return resolve(target, (stored) => accepted(stored.read(), at));
    },

    set<T>(target: Reference<W, T>, next: NoInfer<T>) {
      return change(target, (stored) => stored.prepare(next));
    },

    connect<
      const Keys extends readonly [PropertyKey, ...PropertyKey[]],
      Provider extends Readonly<
        Record<NoInfer<Keys[number]>, Reading<W, unknown> | undefined>
      >,
    >(roles: Keys, provider: Provider): Outcome<Lifetime<W>> {
      return access<Lifetime<W>>(provider, () => {
        const selection = select<Keys[number], Reading<W, unknown>>(
          roles,
          provider,
          (ref) => {
            const member = members.get(ref);
            return member !== undefined && "read" in member;
          },
        );
        if (selection.cause) return { accepted: false, ...selection, revision };
        return commit(() => {
          const release = required.retain(selection.uses);
          return issue<Retire>({
            retire() {
              release();
            },
          });
        });
      });
    },

    withdraw(target: Lifetime<W>) {
      return retire(target, () => undefined);
    },

    replace<U>(
      target: Lifetime<W>,
      replacement: Description<U>,
      ...policy: Capture<U>
    ) {
      return releasable(target, () => {
        const prepared = hold(replacement.initial, policy[0]);
        return retire(target, () => enroll(prepared));
      });
    },
  };
}
