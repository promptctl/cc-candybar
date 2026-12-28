import { checkedAccess } from "./provision.js";
import type { Interval, Step } from "./description.js";
import type { Scalar } from "./values.js";
import type { Operation } from "./description.js";

export interface AdvanceNeed {
  readonly kind: "advance";
  readonly cause: string;
}
export interface Activity {
  readonly occurrences?: readonly Scalar[];
  readonly needs: readonly AdvanceNeed[];
}
// Only the solver knows whether it can recover its previous state.
export interface LostState {
  readonly kind: "lost state";
  readonly error: unknown;
  readonly next?: never;
  readonly output?: never;
  readonly needs?: never;
  readonly occurrences?: never;
}
export interface Evolved<S, O> extends Activity {
  readonly kind?: never;
  readonly next: S;
  readonly output: O;
}
export type Evolution<S, I, O> = {
  readonly initial: S;
  readonly supports?: Operation<Step, boolean>;
  readonly evolve: (
    prior: S,
    input: I,
    interval: Interval,
  ) => Evolved<S, O> | LostState;
} & ([S] extends [Scalar]
  ? { readonly capture?: never }
  : { readonly capture: Operation<S, S> });

export interface PreparedEvolution extends Activity {
  readonly kind?: never;
  readonly output: readonly unknown[];
  readonly publish?: () => void;
}

// Retain the requested work and facts before the author reuses its buffers.
function activity(result: Activity, read: ReturnType<typeof checkedAccess>) {
  const requests = read(result, "needs");
  const count = read(requests, "length");
  const needs: AdvanceNeed[] = [];
  for (let i = 0; i < count; i++) {
    const need = read(requests, i);
    if (!need) throw Error("missing interval need");
    needs.push({ kind: read(need, "kind"), cause: read(need, "cause") });
  }
  const values = read(result, "occurrences");
  if (!values) return { needs };
  const length = read(values, "length");
  const occurrences: Scalar[] = [];
  for (let i = 0; i < length; i++) occurrences.push(read(values, i));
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
        ...activity(operation(interval), checkedAccess(check)),
      };
    },
  };
}

// Each installation owns its accepted history. Preparing a result does
// not replace that history until the entire interval commits.
export function history<S, I, O extends readonly unknown[], U>(
  rule: Evolution<S, I, O>,
  get: ReturnType<typeof checkedAccess>,
  input: (sample: (use: U) => () => unknown, check: () => void) => I,
) {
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
    ): PreparedEvolution | LostState {
      const value = input(sample, check);
      const read = checkedAccess(check);
      const before = Reflect.apply(capture, rule, [prior]);
      check();
      const result = Reflect.apply(evolve, rule, [before, value, interval]);
      if (result.kind === "lost state") {
        // Loss is final even when the native diagnostic is unavailable.
        try {
          return { kind: "lost state", error: result.error };
        } catch (error) {
          return { kind: "lost state", error };
        }
      }
      const proposed = read(result, "next");
      check();
      const next = Reflect.apply(capture, rule, [proposed]);
      const output = read(result, "output");
      return {
        ...activity(result, read),
        output,
        publish() {
          prior = next;
        },
      };
    },
  };
}
