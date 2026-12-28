import type { Accounting, Admission, Fault } from "./binding.js";
import type { Clock } from "./clock.js";
import type { Need, Tick } from "./description.js";
import type { Occurrence, Retirement } from "./observation.js";
import {
  role,
  type Calculation,
  type Dependency,
  type Execution,
} from "./plan.js";
import type { Requirements } from "./requirements.js";
import type { Appointment } from "./schedule.js";

export type Scheduled = {
  readonly owner: Admission;
  readonly tick: Tick;
  readonly cause: string;
} & (
  | { readonly kind: "deadline" }
  | { readonly kind: "set" | "withdraw"; readonly target: Admission }
);

export function scheduled(entry: Appointment<Calculation>): Scheduled {
  const { owner, tick, cause, kind } = entry;
  return Object.freeze(
    kind === "deadline"
      ? { kind, owner, tick, cause }
      : { kind, owner, tick, cause, target: entry.target },
  );
}
export interface Inspection {
  readonly clock: Clock;
  readonly revision: number;
  readonly fault?: Fault;
  readonly disposed: boolean;
  readonly members: readonly Admission[];
  readonly associations: ReadonlyArray<{
    readonly connection: Admission;
    readonly target: Admission;
    readonly role: PropertyKey;
    readonly claim?: true;
  }>;
  readonly computations: ReadonlyArray<{
    readonly participant: Admission;
    readonly inputs: readonly Dependency[];
    readonly destinations: readonly Admission[];
    readonly needs: readonly Need[];
  }>;
  readonly ready: ReadonlyArray<{
    readonly participant: Admission;
    readonly cause: string;
  }>;
  readonly waiting: ReadonlyArray<{
    readonly participant: Admission;
    readonly input: PropertyKey;
    readonly target: Admission;
    readonly cause: string;
  }>;
  readonly scheduled: readonly Scheduled[];
  readonly wake?: { readonly tick: Tick; readonly delayNs: bigint };
}

// [LAW:one-source-of-truth] Only an explicit inspection walks the live
// graph. A wait can be visible here without requesting a physical timer.
export function inspect(
  execution: Execution,
  requirements: Requirements,
  needs: (item: Calculation) => readonly Need[] | undefined,
) {
  const associations = Array.from(requirements.values()).flatMap((group) =>
    group.map(({ connection, target, role, claim }) => ({
      connection,
      target,
      role,
      claim,
    })),
  );
  const waiting = [];
  const computations = [];
  for (const item of execution.graph.rank.keys()) {
    const work = needs(item) ?? [];
    computations.push({
      participant: item.ref,
      inputs: item.inputs.map((input) => ({ ...input })),
      destinations: [...item.destinations],
      needs: [...work],
    });
    for (const need of work)
      if (need.kind === "change")
        waiting.push({
          participant: item.ref,
          input: need.input,
          target: role(item, need.input)!.target,
          cause: need.cause,
        });
  }
  const ready = Array.from(execution.due, ([item, cause]) => ({
    participant: item.ref,
    cause,
  }));
  return {
    associations,
    computations,
    ready,
    waiting,
    scheduled: execution.agenda.requests.map(scheduled),
  };
}

interface Captured {
  readonly target: Admission;
  readonly read: () => unknown;
}
export interface Evaluation {
  readonly participant: Admission;
  readonly cause: string;
  readonly inputs: ReadonlyArray<Dependency & Captured>;
  readonly outputs: readonly Captured[];
}

export type Origin =
  | Scheduled
  | { readonly kind: "edit" | "interval" | "dispose" };
export interface Evidence {
  readonly origin: Origin;
  readonly added: readonly Admission[];
  readonly evaluations: readonly Evaluation[];
  readonly changed: ReadonlyArray<
    Captured &
      (
        | { readonly kind: "evaluation"; readonly participant: Admission }
        | { readonly kind: "input" | "contribution" }
      )
  >;
  readonly accounting: readonly Accounting[];
}

export interface Trace extends Evidence {
  readonly revision: number;
  readonly tick: Tick;
  readonly retirements: readonly Retirement[];
  readonly occurrences: ReadonlyArray<Omit<Occurrence<unknown>, "value">>;
}

// [LAW:nothing-unseen] An installed writer need not have run. Attribute
// a change only to a computation or contribution in this publication.
export function evidence(
  origin: Origin,
  added: Iterable<Admission>,
  evaluations: readonly Evaluation[],
  values: Iterable<Admission>,
  read: (ref: Admission) => () => unknown,
  accounting: readonly Accounting[],
): Evidence {
  const producers = new Map<Admission, Admission>();
  const recipients = new Set<Admission>();
  for (const evaluation of evaluations)
    for (const output of evaluation.outputs)
      producers.set(output.target, evaluation.participant);
  for (const fact of accounting) {
    if (fact.kind === "transfer") {
      recipients.add(fact.from);
      recipients.add(fact.to);
    }
    if (fact.kind === "external") recipients.add(fact.subject);
  }
  const changed = Array.from(values, (target): Evidence["changed"][number] => {
    const participant = producers.get(target);
    return Object.freeze(
      participant
        ? {
            kind: "evaluation" as const,
            target,
            participant,
            read: read(target),
          }
        : {
            kind: recipients.has(target)
              ? ("contribution" as const)
              : ("input" as const),
            target,
            read: read(target),
          },
    );
  });
  return {
    origin: Object.freeze(origin),
    added: Object.freeze([...added]),
    evaluations: Object.freeze(evaluations),
    changed: Object.freeze(changed),
    accounting: Object.freeze([...accounting]),
  };
}
