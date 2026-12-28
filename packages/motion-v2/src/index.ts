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

export interface Point<Frame> {
  readonly frame: Frame;
  readonly x: number;
  readonly y: number;
}

// [LAW:one-way-deps] Only mechanics constrains which spaces and units can
// describe a load. A point in an artwork or screen frame is still a point.
export type PhysicalFrame<Id extends symbol> = "world" | { readonly local: Id };
type LoadUnit = "N" | "N s";
export type LoadReceiver<Id extends symbol, Unit extends LoadUnit> = Subject<
  Id,
  { accepts: Unit }
>;

export interface AppliedLoad<Target extends LoadReceiver<symbol, LoadUnit>> {
  readonly target: Target;
  readonly at: Point<PhysicalFrame<Target["id"]>>;
  readonly x: Quantity<Target["accepts"]>;
  readonly y: Quantity<Target["accepts"]>;
}
