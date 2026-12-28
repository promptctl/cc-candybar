import {
  Access,
  type Lifetime,
  type Location,
  type Reading,
  type Read,
  type Reference,
  type Retire,
  type Stored,
} from "./access.js";
import {
  requirements,
  select,
  type Declarations,
  type Endpoints,
} from "./requirements.js";
import type { Operation, Subject } from "./description.js";

type Busy =
  | "checking requirements"
  | "publication in progress"
  | "provider read in progress";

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
        | "incompatible endpoint"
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
      return {
        read: () => capture(captured),
        publish() {
          value = captured;
        },
      };
    },
  };
}

// [LAW:single-enforcer] The scope distinguishes worlds statically. Actual authority
// is the exact reference enrolled in this world's current membership.
export function createWorld<W extends symbol>(_scope: W) {
  const members = new Map<object, Retire | (Retire & Read<unknown>)>();
  const required = requirements<W>();
  let revision = 0;
  let busy: Busy | undefined;

  function exclusive<T>(cause: Busy, perform: () => T): T {
    const previous = busy;
    busy = cause;
    try {
      return perform();
    } finally {
      busy = previous;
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
      return resolve(target, (stored) => {
        const prepared = stored.prepare(next);
        // Preparation can edit membership or add a new constraint on this value.
        return resolve(target, () => {
          const conflict = exclusive("checking requirements", () =>
            required.checkChange(target, prepared),
          );
          if (conflict) return { accepted: false, ...conflict, revision };
          return commit(() => prepared.publish());
        });
      });
    },

    connect<
      const D extends Declarations,
      Provider extends Endpoints<W, NoInfer<D>>,
    >(roles: D, provider: Provider): Outcome<Lifetime<W>> {
      return access<Lifetime<W>>(provider, () => {
        const selection = select<W, D>(roles, provider);
        if (selection.cause) return { accepted: false, ...selection, revision };
        const conflict = exclusive("checking requirements", () =>
          required.checkConnection(selection.uses, (ref) => {
            const member = members.get(ref);
            return member && "read" in member ? member : undefined;
          }),
        );
        if (conflict) return { accepted: false, ...conflict, revision };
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
