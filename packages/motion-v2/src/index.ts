// [LAW:composability] Operations take their dependencies as values, even outside a world.
export type Operation<Input, Output> = (input: Input) => Output;

// [LAW:types-are-the-program] A symbol names a subject in the author's description.
// A live world supplies its own lifetime when it accepts that description.
export interface Subject<Id extends symbol, Data extends object> {
  readonly id: Id;
  readonly data: Readonly<Data>;
}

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
  Roles extends { [K in keyof Roles]-?: Subject<symbol, object> },
> = Subject<Id, { readonly endpoints: Readonly<Roles> }>;
