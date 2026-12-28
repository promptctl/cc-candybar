import { checkedAccess } from "./provision.js";
import type { Interval, Step } from "./clock.js";
import type { Scalar } from "./values.js";
import type { Operation } from "./description.js";

export interface AdvanceNeed {
  readonly kind: "advance";
  readonly cause: string;
}
export interface Evolved<S, O> {
  readonly next: S;
  readonly output: O;
  readonly needs: readonly AdvanceNeed[];
}
export type Evolution<S, I, O> = {
  readonly initial: S;
  readonly supports?: Operation<Step, boolean>;
  readonly evolve: (prior: S, input: I, interval: Interval) => Evolved<S, O>;
} & ([S] extends [Scalar]
  ? { readonly capture?: never }
  : { readonly capture: Operation<S, S> });

export interface PreparedEvolution {
  readonly output: readonly unknown[];
  readonly publish: () => void;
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
  let outstanding: readonly AdvanceNeed[] = [];
  return {
    get needs() {
      return outstanding;
    },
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
    ): PreparedEvolution {
      const value = input(sample, check);
      const read = checkedAccess(check);
      const before = Reflect.apply(capture, rule, [prior]);
      check();
      const result = Reflect.apply(evolve, rule, [before, value, interval]);
      const proposed = read(result, "next");
      check();
      const next = Reflect.apply(capture, rule, [proposed]);
      const output = read(result, "output");
      const requests = read(result, "needs");
      const count = read(requests, "length");
      const needs: AdvanceNeed[] = [];
      for (let i = 0; i < count; i++) {
        const need = read(requests, i);
        if (!need) throw Error("missing interval need");
        needs.push({ kind: read(need, "kind"), cause: read(need, "cause") });
      }
      return {
        output,
        publish() {
          prior = next;
          outstanding = needs;
        },
      };
    },
  };
}
