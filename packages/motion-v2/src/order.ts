import {
  joint,
  type inbox,
  type Delivery,
  type JointWork,
  type Path,
} from "./contribution.js";
import type { Interval } from "./description.js";
import type { Demand } from "./needs.js";
import type { PreparedEvolution } from "./evolution.js";
import type { Need } from "./needs.js";
import { receivingOwner, type Lifetime } from "./access.js";
import type { InputAt } from "./input.js";
import { overlaps } from "./coverage.js";

import type { Measurement, Destination } from "./output.js";
import type { Consequence } from "./declaration.js";
export type { Measurement } from "./output.js";
export type Dependency<W extends symbol> = Measurement<W> &
  Pick<InputAt<W, unknown>, "when">;
type Sample<W extends symbol> = (use: Dependency<W>) => () => unknown;
export type Rule<W extends symbol> =
  | (Demand<Dependency<W>> & {
      readonly path: Path<W>;
      readonly [joint]?: readonly [PropertyKey, PropertyKey];
      readonly prepare?: (
        sample: Sample<W>,
        check: () => void,
        interval: Interval,
        work: JointWork,
      ) => void;
      readonly send: (
        sample: Sample<W>,
        check: () => void,
        interval: Interval,
      ) => Delivery<W>;
    })
  | {
      readonly evaluate: (
        sample: Sample<W>,
        check: () => void,
      ) => readonly unknown[];
    }
  | (Demand<Dependency<W>> & {
      readonly editedNeeds?: (values: readonly unknown[]) => readonly Need[];
      readonly receiving?: ReturnType<typeof inbox<W>>;
      readonly snapshot?: () => unknown;
      readonly initialize?: (
        step: Interval["step"],
        check: () => void,
        saved?: { value: unknown },
      ) => void;
      readonly evolve: (
        sample: Sample<W>,
        check: () => void,
        interval: Interval,
        batch: readonly unknown[],
      ) => PreparedEvolution & { readonly resolve?: Consequence<W> };
    });
export interface Calculation<W extends symbol> {
  readonly rule: Rule<W>;
  readonly owner: Lifetime<W>;
  readonly inputs: ReadonlyArray<Dependency<W>>;
  readonly outputs: ReadonlyArray<Destination<W>>;
}

export interface InstalledPlan<W extends symbol> {
  readonly steps: ReadonlyMap<Lifetime<W>, Calculation<W>>;
  readonly timed: ReadonlySet<Calculation<W>>;
}
export interface CycleEdge {
  readonly owner: object;
  readonly role: PropertyKey;
  readonly target: object;
}

export function empty<W extends symbol>(
  steps = new Map<Lifetime<W>, Calculation<W>>(),
) {
  type Step = Calculation<W>;
  return {
    steps,
    declared: new Map<Step, number>(),
    rank: new Map<Step, number>(),
    timed: new Set<Step>(),
    consumers: new Map<object, Array<{ input: Dependency<W>; step: Step }>>(),
    writers: new Map<object, Array<{ step: Step; output: Destination<W> }>>(),
    joints: new Map<Step, Set<Step>>(),
  };
}
export function recipient<W extends symbol>(
  steps: ReadonlyMap<Lifetime<W>, Calculation<W>>,
  owner: Lifetime<W>,
) {
  const step = steps.get(receivingOwner(owner));
  if (step && "receiving" in step.rule && step.rule.receiving)
    return { step, inbox: step.rule.receiving };
  return undefined;
}

// Follow current inputs and contributions to their producers to report a
// real loop without including a downstream consumer that led to the loop.
export function order<W extends symbol>(all: Map<Lifetime<W>, Calculation<W>>) {
  type Step = Calculation<W>;
  const plan = empty(all);
  const { writers, consumers, declared, rank } = plan;
  for (const step of all.values()) {
    if ("evolve" in step.rule) declared.set(step, declared.size);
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
  const incoming = new Map<
    Step,
    Array<{ producer: Step; role: PropertyKey }>
  >();
  function connect(consumer: Step, producer: Step, role: PropertyKey) {
    const edges = incoming.get(consumer) ?? [];
    edges.push({ producer, role });
    incoming.set(consumer, edges);
  }
  for (const step of all.values()) {
    if ("send" in step.rule) {
      const { from, to } = step.rule.path;
      if (from && receivingOwner(from) === receivingOwner(to))
        return {
          cause: "incompatible endpoint",
          role: "debit",
          target: to,
        } as const;
      for (const owner of from ? [from, to] : [to]) {
        const endpoint = recipient(all, owner);
        if (!endpoint)
          return {
            cause: "inactive endpoint",
            target: owner,
            role: owner === from ? "debit" : "receiver",
          } as const;
        if (
          !endpoint.inbox.allows(
            owner,
            from === undefined ? "computed" : "paired",
          )
        )
          return {
            cause: "incompatible endpoint",
            target: owner,
            role: owner === from ? "debit" : "receiver",
          } as const;
        const roles = step.rule[joint];
        if (roles) {
          const role = roles[owner === from ? 0 : 1];
          const input = step.inputs.find((input) => input.role === role);
          const writer =
            input &&
            writers.get(input.reading)?.find(({ output }) => !output.coverage);
          if (writer?.step !== endpoint.step)
            return {
              cause: "incompatible endpoint",
              target: owner,
              role,
            } as const;
          function join(a: Step, b: Step) {
            const adjacent = plan.joints.get(a) ?? new Set<Step>();
            adjacent.add(b);
            plan.joints.set(a, adjacent);
          }
          join(step, endpoint.step);
          join(endpoint.step, step);
        }
        connect(endpoint.step, step, owner === from ? "debit" : "contribution");
      }
    }
    for (const input of step.inputs) {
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
      connect(step, producer, input.role);
    }
  }
  const active = new Map<Step, number>();
  const path: CycleEdge[] = [];
  const pending: Array<{ step: Step; next: number }> = [];
  // A current reader inherits its producer's timing on that same edge,
  // whether the producer was just visited or ordered by another reader.
  function inherit(consumer: Step, producer: Step) {
    if (plan.timed.has(producer)) plan.timed.add(consumer);
  }
  function enter(step: Step) {
    if (!("evaluate" in step.rule)) plan.timed.add(step);
    active.set(step, path.length);
    pending.push({ step, next: 0 });
  }
  // Use explicit frames so a consumer-first generated assembly does not
  // need one JavaScript call frame per link.
  for (const root of all.values()) {
    if (rank.has(root)) continue;
    enter(root);
    for (let frame = pending.at(-1); frame; frame = pending.at(-1)) {
      const { step } = frame;
      const edge = incoming.get(step)?.[frame.next++];
      if (!edge) {
        active.delete(step);
        rank.set(step, rank.size);
        pending.pop();
        const parent = pending.at(-1);
        if (parent) inherit(parent.step, step);
        path.pop();
        continue;
      }
      const { producer, role } = edge;
      if (rank.has(producer)) {
        inherit(step, producer);
        continue;
      }
      path.push({
        owner: step.owner,
        role,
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
