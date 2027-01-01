import type { Port, Route, Supply, SupplyProjection } from "./contribution.js";
import type {
  Receiver,
  Operation,
  Interval,
  Step,
  Tick,
} from "./description.js";
import type { Output } from "./output.js";
import type { InputAt } from "./input.js";
import type { Activity, Evolution } from "./evolution.js";
import type {
  Local,
  Events,
  Receiving,
  Query,
  Reading,
  Lifetime,
  Location,
  Slot,
  Reference,
  Transformation,
} from "./access.js";
import type {
  Alias,
  Declarations,
  Endpoints,
  Provider,
} from "./requirements.js";
import type { Inputs, Projection } from "./operation.js";
import type { Description, Capture, Scalar, Retention } from "./values.js";
import type { Writes } from "./writes.js";

// A joint operation chooses one fixed output layout. The operation and
// its destinations cannot independently choose arms of a tuple union.
type Alternative<T, Whole = T> = T extends unknown
  ? [Whole] extends [T]
    ? false
    : true
  : never;
export type Layout<W extends symbol, T extends readonly unknown[]> = {
  readonly [K in keyof T]: Output<W, T[K]>;
} & (number extends T["length"]
  ? never
  : true extends Alternative<T> | Alternative<T["length"]>
    ? never
    : unknown);
export type Roles = readonly [PropertyKey, ...PropertyKey[]];
export type Role<D extends Roles | readonly []> = NoInfer<
  D[number] | Alias<D[number]>
>;
export type Sources<W extends symbol, D extends Roles | readonly []> = Readonly<
  Record<NoInfer<D[number]>, InputAt<W, unknown> | undefined>
>;
type Contribute<W extends symbol> = <
  Q,
  I,
  const D extends Roles,
  const P extends Sources<W, D>,
>(
  to: Port<W, Q>,
  supply: Supply<NoInfer<Q>>,
  operation: Operation<I, NoInfer<Q>>,
  roles: D,
  provider: P,
  project: NoInfer<SupplyProjection<Inputs<D, P>, I>>,
  ...policy: Capture<NoInfer<Q>>
) => Local<Lifetime<W>>;
export type Integration<S, R, I, T, D extends Roles, P, E extends Scalar> =
  | [rule: Evolution<S, R | undefined, T, E>]
  | [
      roles: D,
      provider: P,
      project: (batch: R | undefined, ...inputs: Inputs<D, P>) => I,
      rule: Evolution<S, I, T, E, Role<D>>,
    ];
export interface BatchEdit<W extends symbol> {
  receive<
    const T extends readonly [unknown, ...unknown[]],
    Q,
    R,
    S,
    const E extends Scalar = Scalar,
  >(
    targets: Layout<W, T>,
    receiver: Receiver<Q, R, NoInfer<T>>,
    rule: Evolution<S, NoInfer<R> | undefined, NoInfer<T>, E>,
  ): Local<Receiving<W, Q> & Events<W, E>>;
  receive<
    const T extends readonly [unknown, ...unknown[]],
    Q,
    R,
    S,
    I,
    const D extends Roles,
    const P extends Sources<W, D>,
    const E extends Scalar = Scalar,
  >(
    targets: Layout<W, T>,
    receiver: Receiver<Q, R, NoInfer<T>>,
    roles: D,
    provider: P,
    project: (batch: NoInfer<R> | undefined, ...inputs: Inputs<D, P>) => I,
    rule: Evolution<S, I, NoInfer<T>, E, Role<D>>,
  ): Local<Receiving<W, Q> & Events<W, E>>;
}
export interface EvolutionEdit<W extends symbol> {
  at<T>(
    tick: Tick,
    cause: string,
    target: Reference<W, T> | Local<Reference<W, T>>,
    update: Operation<NoInfer<T>, NoInfer<T>>,
  ): Local<Lifetime<W>>;
  emitAt<const E extends Scalar>(
    tick: Tick,
    cause: string,
    payload: E,
  ): Local<Lifetime<W> & Events<W, E>>;
  queue: EvolutionEdit<W>["at"];
  queueRelease(
    tick: Tick,
    cause: string,
    target: Lifetime<W> | Local<Lifetime<W>>,
  ): Local<Lifetime<W>>;
  transform<
    S,
    I,
    D,
    const K extends Roles,
    const P extends Sources<W, K>,
    const R extends Selection<W>,
    const E extends Scalar = Scalar,
  >(
    rule: Evolution<S, I, D, E, Role<K>>,
    roles: K,
    provider: P,
    project: NoInfer<Projection<K, P, I>>,
    resolve: (
      decision: NoInfer<D>,
      draft: MaterialEdit<W>,
      owner: Lifetime<W>,
    ) => R,
    ...policy: Capture<NoInfer<D>>
  ): Local<Transformation<W, Bindings<R>> & Events<W, E>>;
  receive<
    const T extends readonly [unknown, ...unknown[]],
    Q,
    R,
    S,
    I,
    const D extends Roles,
    const P extends Sources<W, D>,
    const E extends Scalar = Scalar,
  >(
    targets: Layout<W, T>,
    receiver: Receiver<Q, R, NoInfer<T>>,
    ...integration: Integration<S, NoInfer<R>, I, NoInfer<T>, D, P, E>
  ): Local<Receiving<W, Q> & Events<W, E>>;
  submit<Q>(
    to: Receiving<W, Q> | Local<Receiving<W, Q>>,
    source: string,
    amount: NoInfer<Q>,
    ...policy: Capture<NoInfer<Q>>
  ): undefined;
  contribute: Contribute<W>;
  /** Begin contributing only after a declared input changes. */
  contributeOnChange: Contribute<W>;
  transfer<Q, I, const D extends Roles, const P extends Sources<W, D>>(
    to: Route<W, Q>,
    supply: Supply<NoInfer<Q>>,
    operation: Operation<I, NoInfer<Q>>,
    roles: D,
    provider: P,
    project: NoInfer<SupplyProjection<Inputs<D, P>, I>>,
    ...policy: Capture<NoInfer<Q>>
  ): Local<Lifetime<W>>;
  transferEach<Q, I, const D extends Roles, const P extends Sources<W, D>>(
    to: Route<W, Q>,
    supply: Supply<NoInfer<Q>>,
    operation: Operation<I, Iterable<NoInfer<Q>>>,
    roles: D,
    provider: P,
    project: NoInfer<SupplyProjection<Inputs<D, P>, I>>,
    ...policy: Capture<NoInfer<Q>>
  ): Local<Lifetime<W>>;
  onInterval<const E extends Scalar>(
    operation: Operation<Interval, Activity<E>>,
  ): Local<Lifetime<W> & Events<W, E>>;
  evolve<
    const T extends readonly [unknown, ...unknown[]],
    S,
    I,
    const D extends Roles | readonly [],
    const P extends Sources<W, D>,
    const E extends Scalar = Scalar,
  >(
    targets: Layout<W, T>,
    rule: Evolution<S, I, NoInfer<T>, E, Role<D>>,
    roles: D,
    provider: P,
    project: NoInfer<Projection<D, P, I>>,
  ): Local<Lifetime<W> & Events<W, E>>;
}
export interface Additions<W extends symbol> {
  derive<T, I, const D extends Roles, const P extends Sources<W, D>>(
    target: Output<W, T>,
    operation: Operation<I, NoInfer<T>>,
    roles: D,
    provider: P,
    project: NoInfer<Projection<D, P, I>>,
  ): Local<Lifetime<W>>;
  solve<
    const T extends readonly [unknown, ...unknown[]],
    I,
    const D extends Roles,
    const P extends Sources<W, D>,
  >(
    targets: Layout<W, T>,
    operation: Operation<I, NoInfer<T>>,
    roles: D,
    provider: P,
    project: NoInfer<Projection<D, P, I>>,
  ): Local<Lifetime<W>>;
  admit<T, Next = T>(
    allocate: () => Location<T, Next>,
  ): Local<Reference<W, T, Next>>;
  slot<T>(
    description: Description<T>,
    ...policy: Retention<T>
  ): Local<Slot<W, T>>;
  install<T>(
    description: Description<T>,
    ...policy: Retention<T>
  ): Local<Reference<W, T>>;
  bind<
    I,
    O,
    const D extends Declarations,
    const P extends Endpoints<W, NoInfer<D>, true>,
  >(
    operation: Operation<I, O>,
    roles: D,
    provider: Provider<D, P>,
    project: NoInfer<Projection<D, P, I>>,
  ): Local<Query<W, O>>;
  connect<
    const D extends Declarations,
    P extends Endpoints<W, NoInfer<D>, true>,
  >(
    roles: D,
    provider: Provider<D, P>,
  ): Local<Lifetime<W>>;
}

export const useReading = Symbol.for("@promptctl/candymotion/edit-reading");
export const useReceiver = Symbol.for("@promptctl/candymotion/edit-receiver");
export const useTime = Symbol.for("@promptctl/candymotion/edit-time");
export const admitStamped = Symbol.for(
  "@promptctl/candymotion/stamped-admission",
);

export interface StampedAdmission<W extends symbol> {
  [admitStamped]<T, Next = T>(
    allocate: () => Location<T, Next>,
    onRetired: (revision: number) => void,
  ): Local<Reference<W, T, Next>>;
}

export interface Edit<W extends symbol> extends Writes<W>, Additions<W> {
  [useReading](
    reading: Reading<W, unknown>,
    active?: () => boolean,
  ): () => undefined;
  [useReceiver](
    reading: Reading<W, unknown>,
    receiver: Lifetime<W>,
  ): () => undefined;
  withdraw(target: Lifetime<W>): undefined;
  replace<T>(
    target: Lifetime<W>,
    description: Description<T>,
    ...policy: Retention<T>
  ): Local<Reference<W, T>>;
}

export type TimedEdit<W extends symbol> = Edit<W> &
  BatchEdit<W> &
  Omit<EvolutionEdit<W>, "receive"> & {
    [admitStamped]: StampedAdmission<W>[typeof admitStamped];
    [useTime](): { readonly tick: Tick; readonly step: Step };
  };

export type Selection<W extends symbol> =
  | ReadonlyArray<Local<Lifetime<W>>>
  | undefined;
type Bound<T> = T extends Local<infer Ref> ? Ref : never;
// Only numeric positions are published. An author can attach arbitrary
// metadata to the input tuple without making it part of the output.
type Issued<R> = { readonly [K in keyof R]: Bound<R[K]> };
type Positions<
  R extends readonly unknown[],
  A extends readonly unknown[] = readonly [],
> = number extends R["length"]
  ? readonly [...Issued<R>]
  : A["length"] extends R["length"]
    ? A
    : Positions<R, readonly [...A, Bound<R[A["length"]]>]>;
export type Bindings<R> = R extends readonly unknown[]
  ? Positions<R>
  : undefined;

export type MaterialEdit<W extends symbol> = TimedEdit<W> & {
  split<const R extends readonly [symbol, symbol, ...symbol[]], T>(
    from: Reading<W, unknown> & Lifetime<W>,
    source: string,
    regions: R,
    supply: (region: R[number]) => T,
    complete: (values: ReadonlyMap<R[number], NoInfer<T>>) => boolean,
    ...policy: Retention<T>
  ): ReadonlyMap<R[number], Local<Reference<W, T>>>;
  move<Q>(
    from: Reading<W, unknown>,
    to: Reading<W, unknown> | Local<Reading<W, unknown> & Lifetime<W>>,
    source: string,
    amount: Q,
    ...policy: Capture<Q>
  ): undefined;
  exit<Q>(
    from: Reading<W, unknown>,
    source: string,
    amount: Q,
    ...policy: Capture<Q>
  ): undefined;
};
export type Consequence<W extends symbol> = (
  draft: MaterialEdit<W>,
) => Selection<W>;
