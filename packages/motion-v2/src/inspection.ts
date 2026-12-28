import type { Accounting, Admission, Fault } from "./binding.js";
import type { Clock } from "./clock.js";
import type { Need, Tick } from "./description.js";
import type { Occurrence, Retirement } from "./observation.js";
import {
  role,
  type Calculation,
  type Dependency,
  type Execution,
  type Reason,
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
    readonly reasons: readonly Reason[];
  }>;
  readonly waiting: ReadonlyArray<{
    readonly participant: Admission;
    readonly input: PropertyKey;
    readonly target: Admission;
    readonly cause: string;
  }>;
  readonly scheduled: readonly Scheduled[];
  readonly wake?: { readonly tick: Tick; readonly delayNs: bigint };
  readonly wakeError?: string;
}

// A final headless tick may still be reachable when the minimum host
// duration at the current rate would overshoot it.
export function inspectWake(wake: () => Inspection["wake"]) {
  try {
    return { wake: wake() };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return { wakeError: error.message };
  }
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
  const ready = Array.from(execution.due, ([item, reasons]) => ({
    participant: item.ref,
    reasons: [...reasons],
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
  readonly reasons: readonly Reason[];
  readonly inputs: ReadonlyArray<Dependency & Captured>;
  readonly outputs: readonly Captured[];
}

export type Origin =
  | Scheduled
  | { readonly kind: "response"; readonly revision: number }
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

// [LAW:nothing-unseen] An installed writer need not have run. Record
// the source with the actual write and expose it only after acceptance.
export function recorder() {
  const evaluations: Evaluation[] = [];
  const changed: Array<Evidence["changed"][number]> = [];
  function evaluation(participant: Admission, reasons: readonly Reason[]) {
    const inputs: Array<Dependency & Captured> = [];
    const outputs: Captured[] = [];
    evaluations.push(
      Object.freeze({
        participant,
        reasons: Object.freeze([...reasons]),
        inputs,
        outputs,
      }),
    );
    return {
      input(input: Dependency, read: () => unknown) {
        inputs.push(Object.freeze({ ...input, read }));
      },
      output(target: Admission, read: () => unknown) {
        outputs.push(Object.freeze({ target, read }));
      },
    };
  }
  function write(
    target: Admission,
    read: () => unknown,
    source: "input" | "contribution" | Admission,
  ) {
    changed.push(
      Object.freeze(
        typeof source === "string"
          ? { kind: source, target, read }
          : { kind: "evaluation" as const, target, read, participant: source },
      ),
    );
  }
  function publish(
    origin: Origin,
    added: Iterable<Admission> = [],
    accounting: readonly Accounting[] = [],
  ): Evidence {
    for (const entry of evaluations) {
      Object.freeze(entry.inputs);
      Object.freeze(entry.outputs);
    }
    return {
      origin: Object.freeze(origin),
      added: Object.freeze([...added]),
      evaluations: Object.freeze(evaluations),
      changed: Object.freeze(changed),
      accounting: Object.freeze([...accounting]),
    };
  }
  return { evaluation, write, publish };
}
