import type {
  Boundary,
  Interval,
  Quantity,
  Evolution,
  Need,
  State,
  Operation,
  Relationship,
  Subject,
  Tick,
} from "./description.js";

// [LAW:one-way-deps] Only a provider with reference data has to define
// how to retain an independent value.
type Scalar = number | string | boolean | bigint | symbol | null | undefined;
type Capture<T> = [T] extends [Scalar]
  ? { capture?: Operation<T, T> }
  : { capture: Operation<T, T> };

export type Description<Id extends symbol, T> = Subject<Id, { initial: T }> &
  Readonly<Capture<T>>;

declare const scope: unique symbol;
declare const reading: unique symbol;
declare const writable: unique symbol;
declare const pending: unique symbol;

// [LAW:types-are-the-program] A name can be installed twice. Object identity
// names one admission. A reader can use just part of the admitted value.
export class Admission<
  W extends symbol = symbol,
  Id extends symbol = symbol,
  T = unknown,
> {
  declare readonly [scope]: W;
  declare readonly [reading]: T;
  constructor(
    private readonly world: symbol,
    readonly id: Id,
  ) {}

  static rejection(target: Admission, instance: symbol) {
    return {
      accepted: false,
      target,
      requirement: "live subject",
      cause: target.world === instance ? "retired reference" : "foreign world",
    } as const;
  }
}

// [LAW:types-are-the-program] Widening a writable reference would admit
// a string into a numeric cell. Connections expose only the reading.
export class Reference<
  W extends symbol,
  Id extends symbol,
  T,
> extends Admission<W, Id, T> {
  declare readonly [writable]: Operation<T, T>;
}

// [LAW:parse-dont-validate] Only a successful edit translates local names
// into live references. A local name contains no provisional admission.
export class Local<R extends Admission = Admission> {
  declare readonly [pending]: R;
  constructor(readonly id: R["id"]) {}
}

export type Target<W extends symbol, T = unknown> =
  | Admission<W, symbol, T>
  | Local<Admission<W, symbol, T>>;

// [LAW:types-are-the-program] Fields can supply a function, but enumerating
// its properties cannot reconstruct a call signature.
type Callable = (...args: never[]) => unknown;
// [LAW:types-are-the-program] A role from a different input alternative
// cannot bypass its binding type as an extra property of this one.
// Index signatures cover a range of keys. Only the named roles of a
// different alternative can be missing here. A tuple names its slots "0", ...
type Keys<I> = I extends unknown
  ? keyof {
      [K in keyof I as string extends K
        ? never
        : number extends K
          ? never
          : symbol extends K
            ? never
            : K]: unknown;
    }
  : never;
type OtherRoles<I, K extends PropertyKey> = {
  readonly [P in Exclude<
    K,
    keyof I | (number extends keyof I ? `${number}` : never)
  >]?: never;
};
export type Inputs<
  W extends symbol,
  I,
  K extends PropertyKey = Keys<I>,
> = I extends Callable
  ? never
  : OtherRoles<I, K> & {
      readonly [K in keyof I]: Target<W, I[K]>;
    };

// [LAW:types-are-the-program] A query binds inputs. Its result is a value
// at evaluation time, not a writable member or a retained sample.
export class Query<
  W extends symbol,
  Id extends symbol,
  I extends object,
  O,
> extends Admission<
  W,
  Id,
  { readonly [K in keyof I]: Admission<W, symbol, I[K]> }
> {
  constructor(
    world: symbol,
    id: Id,
    readonly operation: Operation<I, O>,
  ) {
    super(world, id);
  }
}

export type Resolved<T> = T extends Local<infer R> ? R : T;
export type Bindings<Roles> = {
  readonly [K in keyof Roles]: Resolved<Roles[K]>;
};
export type Reading<T> =
  Resolved<T> extends Admission<symbol, symbol, infer V> ? V : never;

export type Connection<
  Id extends symbol,
  Roles extends Record<PropertyKey, Target<symbol>>,
> = Relationship<Id, Roles> & {
  readonly requirements: NoInfer<{
    readonly [K in keyof Roles]: {
      readonly accepts: Operation<Reading<Roles[K]>, boolean>;
      readonly claim?: true;
    };
  }>;
};

export interface Provider {
  readonly continuation?: "exact";
  readonly name: string;
  prepare(retain: (release: () => void) => void): void | string;
}

export interface Uses {
  readonly providers?: readonly Provider[];
  readonly capacity?: 1;
}

export type Movement =
  | {
      readonly kind: "transfer";
      readonly from: Admission;
      readonly to: Admission;
      readonly quantity: Quantity<string>;
    }
  | {
      readonly kind: "external";
      readonly subject: Admission;
      readonly boundary: Boundary;
      readonly quantity: Quantity<string>;
    }
  | {
      readonly kind: "retirement";
      readonly subject: Admission;
      readonly cause: string;
    }
  | {
      readonly kind: "solved";
      readonly participant: Admission;
      readonly interval: Interval;
      readonly from: Admission;
      readonly to: Admission;
      readonly quantity: Quantity<string>;
    };

export type Accounting = Movement & {
  readonly revision: number;
  readonly tick: Tick;
};

export interface Rejection {
  readonly observationError?: AggregateError;
  readonly accounting?: readonly Accounting[];
  readonly fault?: Fault;
  readonly releaseError?: AggregateError;
  readonly accepted: false;
  readonly target: Target<symbol> | "world";
  readonly requirement: string;
  readonly cause: string;
  readonly connection?: Target<symbol>;
  readonly cycle?: ReadonlyArray<{
    readonly connection: Target<symbol>;
    readonly input: PropertyKey;
    readonly target: Target<symbol>;
  }>;
  readonly conflicts?: readonly [Target<symbol>, Target<symbol>];
}

export type Outcome<T> =
  | {
      readonly accepted: true;
      readonly observationError?: AggregateError;
      readonly result: T;
      readonly accounting: readonly Accounting[];
      readonly revision: number;
      readonly tick: Tick;
      readonly releaseError?: AggregateError;
    }
  | Rejection;

// [LAW:types-are-the-program] Only explicit current inputs order producers.
// An accepted input always refers to initialized data.
export function accepted<T extends Target<symbol>>(target: T) {
  return { timing: "accepted", target } as const;
}

export function current<T extends Target<symbol>>(target: T) {
  return { timing: "current", target } as const;
}

export interface Timed<W extends symbol, T> {
  readonly timing: "current" | "accepted";
  readonly target: Target<W, T>;
}
export type TimedInputs<
  W extends symbol,
  I,
  K extends PropertyKey = Keys<I>,
> = I extends Callable
  ? never
  : OtherRoles<I, K> & {
      readonly [K in keyof I]: Timed<W, I[K]>;
    };

// A producer requires only the write capability of its destination.
type Writer<W extends symbol, T> = Admission<W> & {
  readonly [writable]: Operation<T, unknown>;
};
export type Destination<W extends symbol, T> =
  | Writer<W, T>
  | Local<Writer<W, T>>;

export type Participant<
  Id extends symbol,
  S,
  I extends object,
  O extends readonly [unknown, ...unknown[]],
> = Description<Id, S> &
  State<S, Evolution<S, I, O>> & {
    readonly continuation?: "exact";
    readonly initialNeeds: ReadonlyArray<Need<keyof I>>;
  };

// [LAW:types-are-the-program] Each output slot must accept every value
// returned there, even when a rule can return alternative tuples.
export type Destinations<W extends symbol, O> = [O] extends [
  readonly [infer Head, ...infer Rest],
]
  ? readonly [Destination<W, Head>, ...Destinations<W, Rest>]
  : [O] extends [readonly []]
    ? readonly []
    : never;

export interface Fault {
  readonly participant: Admission;
  readonly cause: string;
  readonly revision: number;
  readonly tick: Tick;
}

declare const accepts: unique symbol;

export class Receiving<
  W extends symbol,
  Id extends symbol,
  T,
  U extends string,
> extends Reference<W, Id, T> {
  declare readonly [accepts]: Operation<U, void>;
}

type Inlet<W extends symbol, U extends string> = Admission<W> & {
  readonly [accepts]: Operation<U, void>;
};

export type Recipient<W extends symbol, U extends string> =
  | Inlet<W, U>
  | Local<Inlet<W, U>>;

// [LAW:one-source-of-truth] References name admissions, including distinct
// installations of a shared definition and tombstones in unread records.
export function identities(instance: symbol) {
  const issued = new Map<Admission, Admission>();
  return (ref: Admission): Admission => {
    const prior = issued.get(ref);
    if (prior) return prior;
    const next =
      ref instanceof Query
        ? new Query(instance, ref.id, ref.operation)
        : ref instanceof Receiving
          ? new Receiving(instance, ref.id)
          : ref instanceof Reference
            ? new Reference(instance, ref.id)
            : new Admission(instance, ref.id);
    issued.set(ref, next);
    return next;
  };
}
