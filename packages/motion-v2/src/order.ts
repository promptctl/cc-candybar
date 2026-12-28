import type { Interval } from "./clock.js";
import type { PreparedEvolution, AdvanceNeed } from "./evolution.js";
import type { Lifetime } from "./access.js";
import type { Use } from "./requirements.js";
import type { InputAt } from "./input.js";
import type { Span } from "./coverage.js";
import { overlaps } from "./coverage.js";
import type { Writes } from "./writes.js";

export interface Measurement<W extends symbol> extends Use<W> {
  readonly select: (whole: unknown) => unknown;
  readonly same: (a: unknown, b: unknown) => boolean;
}
export type Dependency<W extends symbol> = Measurement<W> &
  Pick<InputAt<W, unknown>, "when">;
export interface Destination<W extends symbol> extends Measurement<W> {
  readonly coverage?: Span;
  readonly assign: (writes: Writes<W>, value: unknown) => void;
}
type Sample<W extends symbol> = (use: Dependency<W>) => () => unknown;
export type Rule<W extends symbol> =
  | {
      readonly evaluate: (
        sample: Sample<W>,
        check: () => void,
      ) => readonly unknown[];
    }
  | {
      readonly needs: readonly AdvanceNeed[];
      readonly initialize: (step: Interval["step"], check: () => void) => void;
      readonly evolve: (
        sample: Sample<W>,
        check: () => void,
        interval: Interval,
      ) => PreparedEvolution;
    };
export interface Calculation<W extends symbol> {
  readonly rule: Rule<W>;
  readonly owner: Lifetime<W>;
  readonly inputs: ReadonlyArray<Dependency<W>>;
  readonly outputs: ReadonlyArray<Destination<W>>;
}

export interface CycleEdge {
  readonly owner: object;
  readonly role: PropertyKey;
  readonly target: object;
}

export function empty<W extends symbol>() {
  type Step = Calculation<W>;
  return {
    steps: new Map<Lifetime<W>, Step>(),
    rank: new Map<Step, number>(),
    timed: new Set<Step>(),
    consumers: new Map<object, Array<{ input: Dependency<W>; step: Step }>>(),
    writers: new Map<object, Array<{ step: Step; output: Destination<W> }>>(),
  };
}
// Only current inputs require a producer. Follow their edges to report a
// real loop without including a downstream consumer that led to the loop.
export function order<W extends symbol>(all: Map<Lifetime<W>, Calculation<W>>) {
  type Step = Calculation<W>;
  const plan = empty<W>();
  const { writers, consumers, steps: done, rank } = plan;
  for (const step of all.values()) {
    for (const input of step.inputs) {
      const entries = consumers.get(input.reading) ?? [];
      entries.push({ input, step });
      consumers.set(input.reading, entries);
    }
    for (const output of step.outputs) {
      const entries = writers.get(output.reading) ?? [];
      const conflict = entries.find((other) =>
        overlaps(output.coverage, other.output.coverage),
      );
      if (conflict)
        return {
          cause: "competing writers",
          target: output.reading,
          owners: [conflict.step.owner, step.owner],
        } as const;
      entries.push({ step, output });
      writers.set(output.reading, entries);
    }
  }
  const active = new Map<Step, number>();
  const path: CycleEdge[] = [];
  const pending: Array<{ step: Step; next: number }> = [];
  function enter(step: Step) {
    active.set(step, path.length);
    pending.push({ step, next: 0 });
  }
  // Use explicit frames so a consumer-first generated assembly does not
  // need one JavaScript call frame per link.
  for (const root of all.values()) {
    if (done.has(root.owner)) continue;
    enter(root);
    for (let frame = pending.at(-1); frame; frame = pending.at(-1)) {
      const { step } = frame;
      const input = step.inputs[frame.next++];
      if (!input) {
        active.delete(step);
        if (
          "evolve" in step.rule ||
          step.inputs.some(
            (input) =>
              input.when === "current" &&
              writers.get(input.reading)?.some((w) => plan.timed.has(w.step)),
          )
        )
          plan.timed.add(step);
        rank.set(step, done.size);
        done.set(step.owner, step);
        pending.pop();
        path.pop();
        continue;
      }
      if (input.when === "accepted") continue;
      const producer = writers
        .get(input.reading)
        ?.find((entry) => !entry.output.coverage)?.step;
      if (!producer)
        return {
          cause: "missing producer",
          target: input.reading,
          role: input.role,
        } as const;
      if (done.has(producer.owner)) continue;
      path.push({
        owner: step.owner,
        role: input.role,
        target: producer.owner,
      });
      const start = active.get(producer);
      if (start !== undefined)
        return {
          cause: "current dependency cycle",
          target: producer.owner,
          cycle: path.slice(start),
        } as const;
      enter(producer);
    }
  }
  return { plan } as const;
}
