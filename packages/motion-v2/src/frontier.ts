import type { Identity, Lifetime, Reading, registry } from "./access.js";
import type { Calculation, Dependency } from "./order.js";
import { resolveNeeds, type Need } from "./needs.js";
import type { Queued, Signal } from "./work.js";
import type { Outstanding, Recipients } from "./contribution.js";
import { destinations, type OutputBinding } from "./output.js";
import { endpoint, type Endpoint } from "./requirements.js";

import { savedData, Unsupported } from "./provision.js";

type Key = Identity<symbol>;
export type Earlier<W extends symbol> = WeakMap<
  Dependency<W>,
  (() => unknown) | { readonly selected: unknown }
>;
export interface Resumed<W extends symbol> {
  pending: ReadonlyMap<Calculation<W>, Queued<W>>;
  overridden: ReadonlyMap<Reading<W, unknown>, Earlier<W>>;
}
export interface Execution<W extends symbol> {
  steps: ReadonlyMap<Lifetime<W>, Calculation<W>>;
  trigger: (step: Calculation<W>) => Queued<W> | undefined;
  overridden: ReadonlyMap<Reading<W, unknown>, Earlier<W>>;
}
type Participant =
  | { kind: "calculation" }
  | {
      kind: "contribution";
      route: Recipients<symbol>;
      needs: readonly Need[];
    }
  | {
      kind: "evolution";
      history?: { value: unknown };
      inbox?: readonly Outstanding[];
      needs: readonly Need[];
    };
type Pending = Participant & {
  index: number;
  inputs: ReadonlyArray<
    Endpoint<symbol> & {
      when: "current" | "accepted";
      prior?: { value: unknown };
    }
  >;
  outputs: ReadonlyArray<OutputBinding<symbol>>;
  trigger?: Queued<symbol>;
};
export interface Frontier {
  steps: Map<Key, Pending>;
  overridden: Set<Key>;
}
function participant<W extends symbol>({
  owner,
  rule,
}: Calculation<W>): Participant {
  if ("evaluate" in rule) return { kind: "calculation" };
  const needs = rule.needs.map((need) =>
    need.kind === "change" ? { ...need, input: need.input.role } : need,
  );
  if ("send" in rule)
    return { kind: "contribution", route: { ...rule.path }, needs };
  return {
    kind: "evolution",
    needs,
    inbox: rule.receiving?.snapshot(),
    history: rule.snapshot
      ? { value: savedData(owner, rule.snapshot) }
      : undefined,
  };
}
function matches<W extends symbol>(
  saved: Participant,
  { rule }: Calculation<W>,
  before: (ref: Key) => Key,
) {
  switch (saved.kind) {
    case "calculation":
      return "evaluate" in rule;
    case "contribution":
      return (
        "send" in rule &&
        saved.route.to === before(rule.path.to) &&
        saved.route.from === (rule.path.from && before(rule.path.from))
      );
    case "evolution":
      return (
        "evolve" in rule &&
        !!saved.history === !!rule.snapshot &&
        !!saved.inbox === !!rule.receiving
      );
  }
}
export function captureFrontier<W extends symbol>(
  execution: Execution<W>,
  members: ReturnType<typeof registry<W>>,
): Frontier {
  const steps = new Map<Key, Pending>();
  for (const step of execution.steps.values()) {
    const { inputs, outputs, owner } = step;
    steps.set(owner, {
      index: steps.size,
      ...participant(step),
      trigger: execution.trigger(step),
      inputs: inputs.map((input) => {
        const use = { ...endpoint(input), when: input.when };
        const earlier = execution.overridden.get(input.reading)?.get(input);
        if (!earlier) return use;
        const value = savedData(input.reading, () => {
          const copy = members.value(input.reading)?.copy;
          if (!copy || typeof earlier !== "function")
            throw new Unsupported(input.reading, "missing prior capture");
          return copy(earlier());
        });
        return { ...use, prior: { value } };
      }),
      outputs: destinations(outputs),
    });
  }
  return { steps, overridden: new Set(execution.overridden.keys()) };
}

// Execution order is the order of accepted calculations, even when the
// restoring provider allocates physical storage in a different order.
export function orderSteps<W extends symbol>(
  { steps }: Frontier,
  added: Array<Calculation<W>>,
  before: (id: Key) => Key,
) {
  const ordered = new Array<Calculation<W>>(steps.size);
  for (const step of added) {
    const key = before(step.owner),
      saved = steps.get(key);
    if (
      !saved ||
      !matches(saved, step, before) ||
      saved.inputs.length !== step.inputs.length ||
      step.inputs.some((use, i) => {
        const input = saved.inputs[i];
        return (
          !input ||
          use.when !== input.when ||
          use.role !== input.role ||
          before(use.reading) !== input.endpoint
        );
      }) ||
      saved.outputs.length !== step.outputs.length ||
      step.outputs.some(({ reading, coverage }, i) => {
        const output = saved.outputs[i];
        return (
          !output ||
          before(reading) !== output.target ||
          coverage?.start !== output.coverage?.start ||
          coverage?.end !== output.coverage?.end
        );
      })
    )
      throw new Unsupported(key, "incompatible calculation");
    ordered[saved.index] = step;
  }
  for (const [key, saved] of steps) {
    const step = ordered[saved.index];
    if (!step) throw new Unsupported(key, "missing calculation");
    added[saved.index] = step;
  }
}
function translateSignal<W extends symbol>(
  trigger: Signal<symbol>,
  resolve: (old: Key) => Identity<W>,
): Signal<W> {
  switch (trigger.kind) {
    case "input":
      return {
        ...trigger,
        endpoint: resolve(trigger.endpoint),
      };
    case "override":
      return {
        ...trigger,
        target: resolve(trigger.target),
      };
    default:
      return { ...trigger };
  }
}
function translate<W extends symbol>(
  queued: Queued<symbol>,
  resolve: (old: Key) => Identity<W>,
): Queued<W> {
  if (queued.kind !== "advance" && queued.kind !== "deadline")
    return translateSignal(queued, resolve);
  const { signal, ...demand } = queued;
  return signal
    ? { ...demand, signal: translateSignal(signal, resolve) }
    : demand;
}
export function prepareFrontier<W extends symbol>(
  seed: {
    frontier: Frontier;
    binding: (key: Key) => Identity<W>;
    before: (ref: Key) => Key;
  },
  steps: ReadonlyArray<Calculation<W>>,
  retain: (ref: Reading<W, unknown>, value: unknown) => () => unknown,
): Resumed<W> {
  const pending = new Map<Calculation<W>, Queued<W>>();
  const overridden = new Map<Reading<W, unknown>, Earlier<W>>();
  for (const key of seed.frontier.overridden)
    overridden.set(seed.binding(key) as Reading<W, unknown>, new WeakMap());
  for (const step of steps) {
    const saved = seed.frontier.steps.get(seed.before(step.owner))!;
    if (saved.kind === "evolution" && saved.inbox && "evolve" in step.rule)
      step.rule.receiving?.resume(saved.inbox);
    if ("needs" in saved && "needs" in step.rule)
      step.rule.needs = resolveNeeds(step.inputs, saved.needs);
    if (saved.trigger)
      pending.set(step, translate(saved.trigger, seed.binding));
    step.inputs.forEach((input, index) => {
      const sample = saved.inputs[index]?.prior;
      if (!sample) return;
      const read = retain(input.reading, sample.value);
      overridden.get(input.reading)!.set(input, read);
    });
  }
  return { pending, overridden };
}
