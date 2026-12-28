// [LAW:composability] Operations take their dependencies as values, even outside a world.
export type Operation<Input, Output> = (input: Input) => Output;

// [LAW:types-are-the-program] A symbol names a subject in the author's description.
// A live world supplies its own lifetime when it accepts that description.
export type Subject<Id extends symbol, Data extends object> = Readonly<Data> & {
  readonly id: Id;
};

// [LAW:one-way-deps] A domain supplies its evolution rule as data. An initial
// value alone cannot describe something that changes during simulation.
export interface State<Value, Rule extends object> {
  readonly initial: Value;
  readonly evolution: Rule;
}

// [LAW:composability] A relationship is itself addressable. Each named role
// specifies just the endpoint data its author needs.
export type Relationship<
  Id extends symbol,
  Roles extends Record<keyof Roles, Subject<symbol, object>>,
> = Subject<Id, { endpoints: Readonly<Roles> }>;

// [LAW:types-are-the-program] A measurement carries its meaning into a binding.
export interface Quantity<Unit extends string> {
  readonly unit: Unit;
  readonly value: number;
}

declare const instant: unique symbol;
export type Tick = Quantity<"simulation tick"> & {
  readonly value: number & { readonly [instant]: true };
};

export type Components<Value> = Readonly<Record<"x" | "y", Value>>;
export type Point<Frame> = Components<number> & { readonly frame: Frame };

// [LAW:types-are-the-program] Take each provider separately, then pick one
// of its alternatives. A choice on one provider cannot migrate to another.
export type Bind<T, K extends keyof T> =
  T extends Record<K, infer Choice extends PropertyKey>
    ? { [V in Choice]: T & Readonly<Record<K, V>> }[Choice]
    : never;

// [LAW:one-way-deps] Reading a prescribed field creates no obligation
// to receive the reaction. A receiving model can propose it independently.
export interface Field<Frame, Value> {
  readonly sample: (at: Point<Frame>, time: Tick) => Value;
}

export interface Contribution<Q> {
  readonly amount: Q;
}

export interface Receiver<Q> {
  readonly receive: Operation<Q, Contribution<Q>>;
}

export interface Interval {
  readonly from: Tick;
  readonly to: Tick;
  readonly stepNs: bigint;
}

// [LAW:types-are-the-program] A private advance supplies all its results at
// once. Only a provider that can retry from the accepted state may refuse.
export type EvolutionResult<S, O> =
  | {
      readonly kind: "advance";
      readonly next: S;
      readonly output: O;
      readonly exchanges?: readonly Exchange[];
    }
  | { readonly kind: "refuse"; readonly cause: string }
  | { readonly kind: "fault"; readonly cause: string };

export type Evolution<S, I, O> = (
  prior: S,
  inputs: I,
  interval: Interval,
) => EvolutionResult<S, O>;

// [LAW:one-way-deps] Only the receiver interprets a signed batch in the
// context of its stored representation.
export type Combine<T, Unit extends string> = (
  prior: T,
  batch: ReadonlyArray<Contribution<Quantity<Unit>>>,
  at: Tick,
) =>
  | { readonly kind: "keep"; readonly value: T }
  | { readonly kind: "retire"; readonly cause: string }
  | { readonly kind: "refuse"; readonly cause: string };

export interface Exchange {
  readonly from: number;
  readonly to: number;
  readonly quantity: Quantity<string>;
}
