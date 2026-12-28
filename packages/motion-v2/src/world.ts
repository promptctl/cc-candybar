import type { Operation, Subject } from "./description.js";

// [LAW:one-way-deps] The author knows how to take an independent value
// from its storage. Immutable values can travel unchanged.
export type Description<Id extends symbol, Value> = Subject<
  Id,
  { initial: Value; capture: Operation<Value, Value> }
>;

declare const scope: unique symbol;
declare const writable: unique symbol;
const owner = Symbol("world");

// [LAW:types-are-the-program] A name can be installed twice. Object identity
// names one admission. Scope also distinguishes statically known worlds.
class Admission<W extends symbol, Id extends symbol> {
  declare readonly [scope]: W;
  readonly [owner]: symbol;
  constructor(
    world: symbol,
    readonly id: Id,
  ) {
    this[owner] = world;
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
  | {
      readonly accepted: false;
      readonly target: Admission<symbol, symbol>;
      readonly requirement: "live subject";
      readonly cause: "foreign world" | "retired reference";
    };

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
  function resolve<Id extends symbol, T>(
    target: Reference<W, Id, T>,
  ): Outcome<Cell<T>> {
    const cell = members.get(target) as Cell<T> | undefined;
    if (cell) return accepted(cell);
    return {
      accepted: false,
      target,
      requirement: "live subject",
      cause: target[owner] === instance ? "retired reference" : "foreign world",
    };
  }

  function admit<Id extends symbol, T>({
    id,
    initial,
    capture,
  }: Description<Id, T>) {
    const ref = new Reference<W, Id, T>(instance, id);
    members.set(ref, { value: capture(initial), capture });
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
      const entry = resolve(target);
      if (!entry.accepted) return entry;
      const { capture, value } = entry.result;
      return accepted(capture(value));
    },

    set<Id extends symbol, T>(target: Reference<W, Id, T>, value: NoInfer<T>) {
      const entry = resolve(target);
      if (!entry.accepted) return entry;
      const cell = entry.result;
      cell.value = cell.capture(value);
      return publish(target);
    },

    replace<Id extends symbol, T, Next extends symbol, U>(
      target: Reference<W, Id, T>,
      description: Description<Next, U>,
    ) {
      const entry = resolve(target);
      if (!entry.accepted) return entry;
      const next = admit(description);
      members.delete(target);
      return publish(next);
    },

    withdraw<Id extends symbol, T>(target: Reference<W, Id, T>) {
      const entry = resolve(target);
      if (!entry.accepted) return entry;
      members.delete(target);
      return publish(undefined);
    },
  };
}
