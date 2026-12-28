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

export type Need<K extends PropertyKey = PropertyKey> = {
  readonly cause: string;
} & (
  | { readonly kind: "advance" }
  | { readonly kind: "at"; readonly tick: Tick }
  | { readonly kind: "change"; readonly input: K }
);

export interface Interval {
  readonly kind: "interval" | "deadline";
  readonly from: Tick;
  readonly to: Tick;
  readonly stepNs: bigint;
}

// [LAW:types-are-the-program] A private advance supplies all its results at
// once. Only a provider that can retry from the accepted state may refuse.
export type EvolutionResult<S, O, K extends PropertyKey = PropertyKey> =
  | {
      readonly kind: "advance";
      readonly next: S;
      readonly needs: ReadonlyArray<Need<K>>;
      readonly output: O;
      readonly exchanges?: ReadonlyArray<Exchange<O>>;
      readonly events?: ReadonlyArray<{
        readonly event: Emission;
        readonly offsetNs: bigint;
      }>;
    }
  | { readonly kind: "refuse"; readonly cause: string }
  | { readonly kind: "fault"; readonly cause: string };

export type Evolution<S, I, O> = (
  prior: S,
  inputs: I,
  interval: Interval,
) => EvolutionResult<S, O, keyof I>;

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

// [LAW:types-are-the-program] A solved interaction can only identify
// distinct positions in this producer's own output tuple.
type Index<K> = K extends `${infer N extends number}` ? N : never;
type Positions<O> = O extends readonly unknown[]
  ? number extends O["length"]
    ? number
    : Index<keyof O>
  : never;
type Endpoints<P extends number, K extends number = P> = K extends P
  ? {
      readonly from: K;
      readonly to: number extends P ? number : Exclude<P, K>;
      readonly quantity: Quantity<string>;
    }
  : never;
export type Exchange<O = readonly unknown[]> = Endpoints<Positions<O>>;

export interface Boundary {
  readonly kind: "source" | "outlet";
  readonly cause: string;
}

// [LAW:types-are-the-program] Only the channel that knows how to capture
// its payload can construct an emission. The world transports it opaquely.
export class Emission {
  constructor(
    readonly stream: object,
    private readonly copy: () => unknown,
  ) {}
  read() {
    return this.copy();
  }
}

export class Events<T> {
  constructor(private readonly capture: Operation<T, T>) {}
  readonly of = (input: T): Emission => {
    const value = this.capture(input);
    const event = new Emission(this, () => this.capture(value));
    Object.freeze(event);
    return event;
  };
}
