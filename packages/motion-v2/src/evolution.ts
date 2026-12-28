import { checkedAccess, NumericalFault } from "./provision.js";
import type { Interval, Step, Operation } from "./description.js";
import { hold, type Capture, type Scalar } from "./values.js";

export interface AdvanceNeed {
  readonly kind: "advance";
  readonly cause: string;
}
export type Need<D = PropertyKey> =
  | AdvanceNeed
  | {
      readonly kind: "change";
      readonly input: D;
      readonly cause: string;
    };
export interface TimedOccurrence<E extends Scalar = Scalar> {
  readonly offset: Step;
  readonly payload: E;
}
export interface Activity<E extends Scalar = Scalar> {
  readonly occurrences?: ReadonlyArray<E | TimedOccurrence<E>>;
  readonly needs: readonly Need[];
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
export interface Exchange<
  F extends number = number,
  T extends number = number,
> {
  readonly from: F;
  readonly to: T;
  readonly source: string;
  readonly read: () => unknown;
}
export function exchange<const F extends number, const T extends number, Q>(
  from: F,
  to: T,
  source: string,
  amount: Q,
  ...policy: Capture<Q>
): Exchange<F, T> {
  const { read } = hold(amount, policy[0]);
  return { from, to, source, read };
}
type Position<K> = K extends `${infer N extends number}` ? N : never;
type Between<P extends number> = { [F in P]: Exchange<F, Exclude<P, F>> }[P];
type Covered<O> = O extends readonly unknown[]
  ? Between<Position<keyof O>>
  : never;
export interface Evolved<S, O, E extends Scalar = Scalar> extends Activity<E> {
  readonly exchanges?: ReadonlyArray<Covered<O>>;
  readonly kind?: never;
  readonly next: S;
  readonly output: O;
}
export type Evolution<S, I, O, E extends Scalar = Scalar> = {
  readonly initial: S;
  readonly supports?: Operation<Step, boolean>;
  readonly evolve: (
    prior: S,
    input: I,
    interval: Interval,
  ) => Evolved<S, O, E> | LostState;
} & ([S] extends [Scalar]
  ? { readonly capture?: never }
  : { readonly capture: Operation<S, S> });

export interface PreparedEvolution<O = readonly unknown[]> {
  readonly needs: readonly Need[];
  readonly occurrences?: readonly TimedOccurrence[];
  readonly exchanges?: readonly Exchange[];
  readonly output: O;
  readonly publish?: () => void;
}

// Retain the requested work and facts before the author reuses its buffers.
function activity(
  result: Activity,
  step: Step,
  read: ReturnType<typeof checkedAccess>,
) {
  const requests = read(result, "needs");
  const count = read(requests, "length");
  const needs: Need[] = [];
  for (let i = 0; i < count; i++) {
    const need = read(requests, i);
    if (!need) throw Error("missing interval need");
    const kind = read(need, "kind"),
      cause = read(need, "cause");
    if (kind === "advance") needs.push({ kind, cause });
    else if (kind === "change")
      needs.push({
        kind,
        cause,
        input: read(need as Extract<Need, { kind: "change" }>, "input"),
      });
    else throw Error("invalid interval need");
  }
  const values = read(result, "occurrences");
  if (!values) return { needs };
  const length = read(values, "length");
  const occurrences: TimedOccurrence[] = [];
  for (let i = 0; i < length; i++) {
    const event = read(values, i);
    if (
      (event !== null && typeof event === "object") ||
      typeof event === "function"
    ) {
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
        payload: read(event, "payload"),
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
        ...activity(operation(interval), interval.step, checkedAccess(check)),
      };
    },
  };
}

// Each installation owns its accepted history. Preparing a result does
// not replace that history until the entire interval commits.
export function history<S, I, O, U = never>(
  owner: object,
  rule: Evolution<S, I, O>,
  checkWorld: () => void,
  input: (
    sample: (use: U) => () => unknown,
    check: () => void,
    batch: readonly unknown[],
  ) => I,
) {
  const get = checkedAccess(checkWorld);
  let prior: S = get(rule, "initial");
  const capture = get(rule, "capture") ?? ((v: S) => v);
  const evolve = get(rule, "evolve"),
    supports = get(rule, "supports");
  return {
    needs: [],
    initialize(step: Step, check: () => void) {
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
        ...activity(result, interval.step, read),
        exchanges: read(result, "exchanges"),
        output,
        publish() {
          prior = next;
        },
      };
    },
  };
}
