// [LAW:composability] Operations take their dependencies as values, even outside a world.
export type Operation<Input, Output> = (input: Input) => Output;

// [LAW:composability] The receiving domain determines how compatible inputs
// combine. Evaluating this operation only proposes a result.
type Batch<T> = readonly [T, ...T[]];
export type Position<K> = K extends `${infer N extends number}` ? N : never;
type Validation<Q, Outputs extends readonly unknown[]> = {
  [K in Position<keyof Outputs>]: {
    readonly output: K;
    readonly check: (value: Q, proposed: Outputs[K]) => undefined;
  };
}[Position<keyof Outputs>];
export type SubmissionKey = object | symbol | number | string;
export interface Receiver<
  Input,
  Result,
  Outputs extends readonly unknown[] = readonly unknown[],
> {
  readonly receive: Operation<Batch<Input>, Result>;
  // A mixed receiver can require that its one-ended inputs have a
  // particular shape. Paired inputs get their direction from the route.
  readonly validateExternal?: (value: Input) => undefined;
  // An impossible command must not enter an inbox and poison every retry.
  readonly validateSubmission?:
    | (((value: Input) => undefined) & { readonly output?: never })
    | Validation<Input, Outputs>;
  // Direct submissions with the same key cannot share this receiver's
  // next interval. Unkeyed quantities retain their full multiplicity.
  readonly submissionKey?: Operation<Input, SubmissionKey | undefined>;
  readonly continuation?: { readonly exact: Operation<Input, Input> };
}

export function propose<Input, Result, Provider extends object = object>({
  receiver,
  inputs,
}: {
  readonly receiver: Pick<Receiver<Input, Result>, "receive"> & Provider;
  readonly inputs: Batch<NoInfer<Input>>;
}): Result {
  return receiver.receive(inputs);
}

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

// [LAW:types-are-the-program] Check each alternative on its own. A shorter
// alternative must not hide an invalid additional role on a longer one.
type Identified<Roles> = Roles extends {
  [K in keyof Roles]-?: Subject<symbol, object>;
}
  ? true
  : false;

export type Relationship<Id extends symbol, Roles extends object> =
  false extends Identified<Roles>
    ? never
    : Subject<Id, { endpoints: Readonly<Roles> }>;

// [LAW:types-are-the-program] A measurement carries its meaning into a binding.
export interface Quantity<Unit extends string> {
  readonly unit: Unit;
  readonly value: number;
}

// A provider can lend one row for several measurements. Consume its unit
// and value together before selecting the next component.
export function inUnit<U extends string>(
  expected: U,
  { unit, value }: Quantity<NoInfer<U>>,
) {
  if (unit !== expected || !Number.isFinite(value))
    throw TypeError(`expected a finite value in ${expected}`);
  return value;
}

export function captureQuantity<U extends string>({
  unit,
  value,
}: Quantity<U>): Quantity<U> {
  return Object.freeze({ unit, value });
}

export type Components<Value> = Readonly<Record<"x" | "y", Value>>;
export type Point<Frame> = Components<number> & { readonly frame: Frame };

export interface WorldVector<Unit extends string> {
  readonly frame: "world";
  readonly x: Quantity<Unit>;
  readonly y: Quantity<Unit>;
}

export type VectorReading<Frame, Unit extends string> = Components<
  Quantity<Unit>
> & { readonly frame: Frame };

export function vectorComponents<
  const Frame extends "world" | symbol,
  const Unit extends string,
>(
  frame: Frame,
  unit: Unit,
  vector: VectorReading<NoInfer<Frame>, NoInfer<Unit>>,
) {
  if (vector?.frame !== frame)
    throw RangeError(
      frame === "world"
        ? "expected a world vector"
        : "expected a vector in this field frame",
    );
  const x = inUnit(unit, vector.x);
  const y = inUnit(unit, vector.y);
  return [x, y] as const;
}

export function worldComponents<const Unit extends string>(
  unit: Unit,
  vector: WorldVector<NoInfer<Unit>>,
) {
  return vectorComponents("world", unit, vector);
}

// [LAW:types-are-the-program] Take each provider separately, then pick one
// of its alternatives. A choice on one provider cannot migrate to another.
export type Bind<T, K extends keyof T> =
  T extends Record<K, infer Choice extends PropertyKey>
    ? { [V in Choice]: T & Readonly<Record<K, V>> }[Choice]
    : never;

export type Tick = Quantity<"simulation tick">;

export function tickValue(
  tick: Tick,
  read: <K extends keyof Tick>(source: Tick, key: K) => Tick[K] = (
    source,
    key,
  ) => source[key],
) {
  if (read(tick, "unit") !== "simulation tick")
    throw RangeError("expected a simulation tick");
  const value = read(tick, "value");
  if (!Number.isSafeInteger(value) || value < 0)
    throw RangeError("expected a representable tick");
  return value;
}

export function captureTick(tick: Tick): Tick {
  return Object.freeze({ unit: "simulation tick", value: tickValue(tick) });
}

export type Step = Quantity<"simulation ms">;
export interface Interval {
  readonly start: Tick;
  readonly end: Tick;
  readonly step: Step;
}
