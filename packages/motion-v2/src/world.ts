import type { Operation, Subject } from "./description.js";

// [LAW:one-way-deps] Scalars already travel by value. Only a provider
// with reference data has to define how to retain an independent value.
type Scalar = number | string | boolean | bigint | symbol | null | undefined;
type Capture<T> = [T] extends [Scalar]
  ? { capture?: Operation<T, T> }
  : { capture: Operation<T, T> };

export type Description<Id extends symbol, Value> = Subject<
  Id,
  { initial: Value }
> &
  Readonly<Capture<Value>>;

declare const scope: unique symbol;
declare const writable: unique symbol;

// [LAW:types-are-the-program] A name can be installed twice. Object identity
// names one admission. Scope also distinguishes statically known worlds.
class Admission<W extends symbol, Id extends symbol> {
  declare readonly [scope]: W;
  constructor(
    private readonly world: symbol,
    readonly id: Id,
  ) {}

  static rejection(target: Admission<symbol, symbol>, instance: symbol) {
    return {
      accepted: false,
      target,
      requirement: "live subject",
      cause: target.world === instance ? "retired reference" : "foreign world",
    } as const;
  }
}

// [LAW:types-are-the-program] A writable reference is invariant in its value.
// Widening a number to number | string would admit a string into a numeric cell.
class Reference<W extends symbol, Id extends symbol, Value> extends Admission<
  W,
  Id
> {
  declare readonly [writable]: Operation<Value, Value>;
}
export type { Reference };

export type Outcome<T> =
  | { readonly accepted: true; readonly result: T; readonly revision: number }
  | ReturnType<typeof Admission.rejection>;

interface Cell<T> {
  value: T;
  readonly capture: Operation<T, T>;
}

export function createWorld<W extends symbol>(_scope: W) {
  const instance = Symbol();
  const members = new Map<Admission<W, symbol>, unknown>();
  let revision = 0;

  function accepted<T>(result: T): Outcome<T> {
    return { accepted: true, result, revision };
  }

  // [LAW:single-enforcer] Membership is checked before any read or change.
  // Only admit() pairs a cell with its fresh, invariant reference.
  function resolve<Id extends symbol, T, R>(
    target: Reference<W, Id, T>,
    use: Operation<Cell<T>, Outcome<R>>,
  ): Outcome<R> {
    const cell = members.get(target) as Cell<T> | undefined;
    return cell ? use(cell) : Admission.rejection(target, instance);
  }

  function admit<Id extends symbol, T>(description: Description<Id, T>) {
    const { id, initial } = description;
    // [LAW:composability] A provider method keeps its receiver for later reads.
    const capture: Operation<T, T> =
      description.capture?.bind(description) ?? ((value) => value);
    const ref = new Reference<W, Id, T>(instance, id);
    members.set(ref, { value: capture(initial), capture } satisfies Cell<T>);
    return ref;
  }

  function publish<T>(result: T) {
    revision++;
    return accepted(result);
  }

  return {
    get revision() {
      return revision;
    },
    get size() {
      return members.size;
    },

    install<Id extends symbol, T>(description: Description<Id, T>) {
      return publish(admit(description));
    },

    read<Id extends symbol, T>(target: Reference<W, Id, T>): Outcome<T> {
      return resolve(target, ({ capture, value }) => accepted(capture(value)));
    },

    set<Id extends symbol, T>(target: Reference<W, Id, T>, value: NoInfer<T>) {
      return resolve(target, (cell) => {
        const { capture } = cell;
        cell.value = capture(value);
        return publish(target);
      });
    },

    replace<Id extends symbol, T, Next extends symbol, U>(
      target: Reference<W, Id, T>,
      description: Description<Next, U>,
    ) {
      return resolve(target, () => {
        const next = admit(description);
        members.delete(target);
        return publish(next);
      });
    },

    withdraw<Id extends symbol, T>(target: Reference<W, Id, T>) {
      return resolve(target, () => {
        members.delete(target);
        return publish(undefined);
      });
    },
  };
}
