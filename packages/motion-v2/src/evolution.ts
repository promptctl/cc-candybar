import {
  checkedAccess,
  NumericalFault,
  Unsupported,
  savedData,
} from "./provision.js";
import {
  captureQuantity,
  type Interval,
  type Step,
  type Operation,
  type Position,
} from "./description.js";
import {
  hold,
  isScalar,
  scalar,
  captureFor,
  type Exact,
  type Capture,
  type Scalar,
} from "./values.js";

import { captureNeeds, type Need } from "./needs.js";
export function eventPayload(value: unknown): Scalar {
  if (!isScalar(value)) throw TypeError("expected a scalar occurrence");
  return value;
}
const observation = Symbol.for("@promptctl/candymotion/observation");
export interface TimedOccurrence<E extends Scalar = Scalar> {
  readonly [observation]?: {
    readonly key: symbol;
    readonly data: unknown;
    readonly exact: boolean;
  };
  readonly offset: Step;
  readonly payload: E;
}
// A reader can retain facts after the emitter or even the whole world
// has gone. Only the sample travels, never the capture operation.
export function checkMeasurement(owner: object, event: TimedOccurrence) {
  const sample = event[observation];
  if (!sample) return;
  const value = savedData(owner, () => sample.data);
  if (!isScalar(value) && !sample.exact)
    throw new Unsupported(owner, "measurement has no exact capture");
}
export function measurements<T>(capture: Operation<T, T> | Exact<T>) {
  return sampleFormat(Symbol(), capture);
}
// Built-in formats can identify a compatible reading across package copies.
export function sampleFormat<T>(
  key: symbol,
  policy: Operation<T, T> | Exact<T>,
) {
  const exact = typeof policy !== "function";
  const capture = captureFor(policy);
  return {
    at<const E extends Scalar>(
      offset: Step,
      payload: E,
      value: T,
    ): TimedOccurrence<E> {
      return {
        offset: captureQuantity(offset),
        payload,
        [observation]: Object.freeze({ key, exact, data: capture(value) }),
      };
    },
    read(event: TimedOccurrence): T | undefined {
      const sample = event[observation];
      return sample?.key === key ? capture(sample.data as T) : undefined;
    },
  };
}

export interface Activity<
  E extends Scalar = Scalar,
  K extends PropertyKey = never,
> {
  readonly occurrences?: ReadonlyArray<E | TimedOccurrence<E>>;
  readonly needs: ReadonlyArray<Need<K>>;
}
// Only the solver knows whether it can recover its previous state.
export interface LostState {
  readonly kind: "lost state";
  readonly error: unknown;
  readonly next?: never;
  readonly output?: never;
  readonly needs?: never;
  readonly occurrences?: never;
  readonly exchanges?: never;
}
// Internal observations of a prescribed load have one recipient, unlike an
// exchange. They become evidence only when the interval publishes.
export const appliedLoads = Symbol.for("@promptctl/candymotion/applied-loads");
export interface LoadDraft {
  readonly output: number;
  readonly member: symbol;
  readonly source: string;
  readonly amount: unknown;
}
export interface Exchange<
  F extends number | symbol = number,
  T extends number | symbol = number,
> {
  readonly from: F;
  readonly to: T;
  readonly source: string;
  readonly read: () => unknown;
}
export function exchange<
  const F extends number | symbol,
  const T extends number | symbol,
  Q,
>(
  from: F,
  to: T,
  source: string,
  amount: Q,
  ...policy: Capture<Q>
): Exchange<F, T> {
  const { read } = hold(amount, policy[0]);
  return { from, to, source, read };
}
type Between<P extends number> = { [F in P]: Exchange<F, Exclude<P, F>> }[P];
type Covered<O> = O extends readonly unknown[]
  ? Between<Position<keyof O>>
  : never;
export interface Evolved<
  S,
  O,
  E extends Scalar = Scalar,
  K extends PropertyKey = never,
> extends Activity<E, K> {
  readonly exchanges?: ReadonlyArray<Covered<O>>;
  readonly [appliedLoads]?: readonly LoadDraft[];
  readonly kind?: never;
  readonly next: S;
  readonly output: O;
}
export type Evolution<
  S,
  I,
  O,
  E extends Scalar = Scalar,
  K extends PropertyKey = never,
> = {
  readonly initial: S;
  /** Work needed before the first evaluation; omitted rules run on installation. */
  readonly initialNeeds?: ReadonlyArray<Need<K>>;
  readonly continuation?: "exact";
  readonly supports?: Operation<Step, boolean>;
  readonly evolve: (
    prior: S,
    input: I,
    interval: Interval,
  ) => Evolved<S, O, E, K> | LostState;
} & ([S] extends [Scalar]
  ? { readonly capture?: never }
  : { readonly capture: Operation<S, S> });

export interface PreparedEvolution<O = readonly unknown[]> {
  readonly needs: readonly Need[];
  readonly occurrences?: readonly TimedOccurrence[];
  readonly exchanges?: readonly Exchange[];
  readonly loads?: readonly LoadDraft[];
  readonly output: O;
  readonly publish?: () => void;
}

// Retain the requested work and facts before the author reuses its buffers.
function activity(
  result: Activity<Scalar, PropertyKey>,
  interval: Interval,
  check: () => void,
) {
  const read = checkedAccess(check);
  const { step } = interval;
  const needs = captureNeeds(read(result, "needs"), interval.end.value, check);
  const values = read(result, "occurrences");
  if (!values) return { needs };
  const length = read(values, "length");
  const occurrences: TimedOccurrence[] = [];
  for (let i = 0; i < length; i++) {
    const event = read(values, i);
    if (!isScalar(event)) {
      const offset = read(event, "offset"),
        unit = read(offset, "unit"),
        value = read(offset, "value");
      if (
        unit !== step.unit ||
        !Number.isFinite(value) ||
        value < 0 ||
        value > step.value
      )
        throw RangeError("occurrence outside interval");
      occurrences.push({
        offset: Object.freeze({ unit, value }),
        payload: eventPayload(read(event, "payload")),
        [observation]: read(event, observation),
      });
    } else occurrences.push({ offset: step, payload: event });
  }
  return { needs, occurrences };
}

export function periodic(operation: Operation<Interval, Activity>) {
  return {
    needs: [],
    evolve(
      _sample: unknown,
      check: () => void,
      interval: Interval,
    ): PreparedEvolution {
      return {
        output: [],
        ...activity(operation(interval), interval, check),
      };
    },
  };
}

// Each installation owns its accepted history. Preparing a result does
// not replace that history until the entire interval commits.
export function history<S, I, O, U = never>(
  owner: object,
  rule: Evolution<S, I, O, Scalar, PropertyKey>,
  checkWorld: () => void,
  restoring: boolean,
  input: (
    sample: (use: U) => () => unknown,
    check: () => void,
    batch: readonly unknown[],
  ) => I,
  recordsLoads = false,
) {
  const get = checkedAccess(checkWorld);
  let prior: S;
  if (!restoring) prior = get(rule, "initial");
  const capture = get(rule, "capture") ?? scalar<S>;
  const initialNeeds = restoring ? undefined : get(rule, "initialNeeds");
  function exact() {
    if (get(rule, "continuation") !== "exact")
      throw new Unsupported(owner, "evolution has no exact continuation");
  }
  const evolve = get(rule, "evolve"),
    supports = get(rule, "supports");
  return {
    needs: [],
    initialNeeds,
    snapshot() {
      exact();
      return Reflect.apply(capture, rule, [prior]);
    },
    initialize(step: Step, check: () => void, saved?: { value: unknown }) {
      if (saved) {
        exact();
        prior = saved.value as S;
      }
      check();
      if (supports && !Reflect.apply(supports, rule, [step]))
        throw RangeError("unsupported simulation step");
      check();
      prior = Reflect.apply(capture, rule, [prior]);
    },
    evolve(
      sample: (use: U) => () => unknown,
      check: () => void,
      interval: Interval,
      batch: readonly unknown[],
    ): PreparedEvolution<O> {
      const value = input(sample, check, batch);
      check();
      const read = checkedAccess(check);
      const before = Reflect.apply(capture, rule, [prior]);
      check();
      const result = Reflect.apply(evolve, rule, [before, value, interval]);
      // A concurrent edit can invalidate the proposal but cannot recover
      // a lost integration. Consult the live world before its diagnostic.
      checkWorld();
      if (result.kind === "lost state")
        throw new NumericalFault(owner, () => result.error);
      const proposed = read(result, "next");
      check();
      const next = Reflect.apply(capture, rule, [proposed]);
      const output = read(result, "output");
      return {
        ...activity(result, interval, check),
        exchanges: read(result, "exchanges"),
        loads: recordsLoads ? read(result, appliedLoads) : undefined,
        output,
        publish() {
          prior = next;
        },
      };
    },
  };
}
