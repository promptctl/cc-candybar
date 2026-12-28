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

type Components<Value> = Readonly<Record<"x" | "y", Value>>;
export type Point<Frame> = Components<number> & { readonly frame: Frame };

// [LAW:one-way-deps] Only mechanics constrains which spaces and units can
// describe a load. A point in an artwork or screen frame is still a point.
export type PhysicalFrame<Id extends symbol> = "world" | { readonly local: Id };
export type LoadReceiver = Subject<
  symbol,
  { accepts: "N" } | { accepts: "N s" }
>;

// [LAW:types-are-the-program] Distribute over complete receivers so alternatives
// cannot exchange their local frames or units.
export type AppliedLoad<T extends LoadReceiver> = T extends LoadReceiver
  ? Components<Quantity<T["accepts"]>> & {
      // [LAW:locality-or-seam] Paint or other capabilities on T do not constrain the sender.
      readonly target: Pick<T, keyof LoadReceiver>;
      readonly at: Point<PhysicalFrame<T["id"]>>;
    }
  : never;

// [LAW:types-are-the-program] The same position can occur on both sides of a
// seam. A geometry element is addressed in a representation and a domain.
export type ElementDomain =
  | "shape"
  | "piece"
  | "point"
  | "face"
  | "corner"
  | "instance";

export interface Element<R extends symbol, D extends ElementDomain> {
  readonly representation: R;
  readonly domain: D;
  readonly id: symbol;
}

// [LAW:composability] The author supplies access to the values. Reading them
// does not require an installation or a particular packed storage layout.
export interface Attribute<R extends symbol, D extends ElementDomain, Value> {
  readonly representation: R;
  readonly domain: D;
  readonly read: Operation<Element<R, D>, Value>;
}
