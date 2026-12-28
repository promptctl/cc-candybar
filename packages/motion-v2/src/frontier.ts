import type { Identity, Lifetime, Reading, registry } from "./access.js";
import type { Calculation, Dependency } from "./order.js";
import { resolveNeeds, type Need } from "./needs.js";
import type { Trigger } from "./work.js";
import type { Outstanding } from "./contribution.js";
import type { Span } from "./coverage.js";

import { savedData, Unsupported } from "./provision.js";

type Key = Identity<symbol>;
export type Earlier<W extends symbol> = WeakMap<Dependency<W>, () => unknown>;
export interface Resumed<W extends symbol> {
  pending: ReadonlyMap<Calculation<W>, Trigger<W>>;
  overridden: ReadonlyMap<Reading<W, unknown>, Earlier<W>>;
}
export interface Execution<W extends symbol> {
  steps: ReadonlyMap<Lifetime<W>, Calculation<W>>;
  trigger: (step: Calculation<W>) => Trigger<W> | undefined;
  overridden: ReadonlyMap<Reading<W, unknown>, Earlier<W>>;
}
interface Pending {
  index: number;
  kind: "evolution" | "calculation" | "contribution";
  route?: { to: Key; from?: Key };
  inbox?: readonly Outstanding[];
  history?: { value: unknown };
  needs?: readonly Need[];
  inputs: ReadonlyArray<{
    when: "current" | "accepted";
    prior?: { value: unknown };
  }>;
  outputs: ReadonlyArray<Span | undefined>;
  trigger?: Trigger<symbol>;
}
export interface Frontier {
  steps: Map<Key, Pending>;
  overridden: Set<Key>;
}
export function captureFrontier<W extends symbol>(
  execution: Execution<W>,
  members: ReturnType<typeof registry<W>>,
): Frontier {
  const steps = new Map<Key, Pending>();
  for (const step of execution.steps.values()) {
    const { inputs, outputs, owner } = step;
    const rule = step.rule;
    const snapshot = "evolve" in rule && rule.snapshot;
    steps.set(owner, {
      index: steps.size,
      kind:
        "evolve" in rule
          ? "evolution"
          : "send" in rule
            ? "contribution"
            : "calculation",
      route: "send" in rule ? { ...rule.path } : undefined,
      inbox: "evolve" in rule ? rule.receiving?.snapshot() : undefined,
      history: snapshot ? { value: savedData(owner, snapshot) } : undefined,
      needs:
        "needs" in rule
          ? rule.needs.map((need) =>
              need.kind === "change"
                ? { ...need, input: need.input.role }
                : need,
            )
          : undefined,
      trigger: execution.trigger(step),
      inputs: inputs.map((input) => {
        const read = execution.overridden.get(input.reading)?.get(input);
        if (!read) return { when: input.when };
        const value = savedData(input.reading, () => {
          const copy = members.value(input.reading)?.copy;
          if (!copy)
            throw new Unsupported(input.reading, "missing prior capture");
          return copy(read());
        });
        return { when: input.when, prior: { value } };
      }),
      outputs: outputs.map(
        ({ coverage }) =>
          coverage && { start: coverage.start, end: coverage.end },
      ),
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
      ("evolve" in step.rule
        ? saved.kind !== "evolution" ||
          !!saved.history !== !!step.rule.snapshot ||
          !!saved.inbox !== !!step.rule.receiving
        : "send" in step.rule
          ? saved.route?.to !== before(step.rule.path.to) ||
            saved.route?.from !==
              (step.rule.path.from && before(step.rule.path.from))
          : saved.kind !== "calculation") ||
      saved.inputs.length !== step.inputs.length ||
      step.inputs.some((use, i) => use.when !== saved.inputs[i]?.when) ||
      saved.outputs.length !== step.outputs.length ||
      step.outputs.some(
        ({ coverage }, i) =>
          coverage?.start !== saved.outputs[i]?.start ||
          coverage?.end !== saved.outputs[i]?.end,
      )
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
function translate<W extends symbol>(
  trigger: Trigger<symbol>,
  resolve: (old: Key) => Identity<W>,
): Trigger<W> {
  switch (trigger.kind) {
    case "input":
      return { ...trigger, endpoint: resolve(trigger.endpoint) };
    case "override":
      return { ...trigger, target: resolve(trigger.target) };
    default:
      return trigger;
  }
}
export function prepareFrontier<W extends symbol>(
  seed: {
    frontier: Frontier;
    binding: (key: Key) => Identity<W>;
    before: (ref: Key) => Key;
  },
  steps: ReadonlyArray<Calculation<W>>,
  copy: (ref: Reading<W, unknown>, value: unknown) => unknown,
): Resumed<W> {
  const pending = new Map<Calculation<W>, Trigger<W>>();
  const overridden = new Map<Reading<W, unknown>, Earlier<W>>();
  for (const key of seed.frontier.overridden)
    overridden.set(seed.binding(key) as Reading<W, unknown>, new WeakMap());
  for (const step of steps) {
    const saved = seed.frontier.steps.get(seed.before(step.owner))!;
    if (saved.inbox && "evolve" in step.rule)
      step.rule.receiving?.resume(saved.inbox);
    if (saved.needs && "needs" in step.rule)
      step.rule.needs = resolveNeeds(step.inputs, saved.needs);
    if (saved.trigger)
      pending.set(step, translate(saved.trigger, seed.binding));
    step.inputs.forEach((input, index) => {
      const sample = saved.inputs[index]?.prior;
      if (!sample) return;
      const value = copy(input.reading, sample.value);
      overridden.get(input.reading)!.set(input, () => value);
    });
  }
  return { pending, overridden };
}
