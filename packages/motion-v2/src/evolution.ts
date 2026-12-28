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
  readonly needs: readonly AdvanceNeed[];
  readonly publish: () => void;
}

// Each installation owns its accepted history. Preparing a result does
// not replace that history until the entire interval commits.
export function history<S, I, O extends readonly unknown[]>(
  rule: Evolution<S, I, O>,
) {
  const initial = rule.initial,
    capture = rule.capture ?? ((v: S) => v);
  const evolve = rule.evolve,
    supports = rule.supports;
  let prior = initial;
  let outstanding: readonly AdvanceNeed[] = [];
  return {
    get needs() {
      return outstanding;
    },
    initialize(step: Step) {
      if (supports && !Reflect.apply(supports, rule, [step]))
        throw RangeError("unsupported simulation step");
      prior = Reflect.apply(capture, rule, [initial]);
    },
    prepare(
      input: I,
      interval: Interval,
      check: () => void,
    ): PreparedEvolution {
      const before = Reflect.apply(capture, rule, [prior]);
      check();
      const result = Reflect.apply(evolve, rule, [before, input, interval]);
      check();
      const next = Reflect.apply(capture, rule, [result.next]);
      check();
      const output = result.output;
      check();
      const needs = Array.from(result.needs, ({ kind, cause }) => ({
        kind,
        cause,
      }));
      return {
        output,
        needs,
        publish() {
          prior = next;
          outstanding = needs;
        },
      };
    },
  };
}
