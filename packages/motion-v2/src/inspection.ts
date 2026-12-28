import type { Identity } from "./access.js";
import type { Span } from "./coverage.js";
import { endpoint, type Endpoint, type Use } from "./requirements.js";
import type { Trigger } from "./work.js";
import type { Scheduled } from "./schedule.js";
import type { Elapsed } from "./clock.js";
import type { Tick } from "./description.js";
import type { Calculation, InstalledPlan } from "./order.js";

export interface TimedRequests<W extends symbol> {
  readonly scheduled: readonly Scheduled<W>[];
  readonly paused: boolean;
  readonly wake: { readonly tick: Tick; readonly delay: Elapsed } | undefined;
}
export interface Inspection<W extends symbol> {
  readonly responses: number;
  readonly members: ReadonlyArray<{
    readonly id: Identity<W>;
    readonly kind: "value" | "slot" | "producer" | "query" | "link";
  }>;
  readonly connections: ReadonlyArray<
    Endpoint<W> & { readonly owner: Identity<W> }
  >;
  readonly work: ReadonlyArray<Installed<W>>;
}

export type Installed<W extends symbol> = {
  readonly owner: Identity<W>;
  readonly interval: boolean;
  readonly trigger: Trigger<W> | undefined;
  readonly waits: ReadonlyArray<{
    readonly role: PropertyKey;
    readonly cause: string;
  }>;
  readonly inputs: ReadonlyArray<
    Endpoint<W> & { readonly when: "accepted" | "current" }
  >;
  readonly outputs: ReadonlyArray<{
    readonly target: Identity<W>;
    readonly coverage?: Span;
  }>;
} & (
  | { readonly kind: "calculation" | "evolution" | "receiver" }
  | {
      readonly kind: "contribution";
      readonly to: Identity<W>;
      readonly from?: Identity<W>;
    }
);

// Project resolved roles and destinations. The values, predicates, patch
// functions and solver history belong to their providers.
export function describe<W extends symbol>(
  members: Inspection<W>["members"],
  uses: Iterable<Use<W>>,
  { steps, timed }: InstalledPlan<W>,
  trigger: (step: Calculation<W>) => Trigger<W> | undefined,
  responses: number,
): Inspection<W> {
  const connections = [];
  for (const use of uses)
    if (!steps.has(use.owner))
      connections.push({ owner: use.owner, ...endpoint(use) });
  const work: Installed<W>[] = [];
  for (const step of steps.values()) {
    const { owner, inputs, outputs, rule } = step;
    const pending = trigger(step);
    const waits = [];
    if ("needs" in rule)
      for (const need of rule.needs)
        if (need.kind === "change")
          waits.push({ role: need.input.role, cause: need.cause });
    const details = {
      trigger: pending && { ...pending },
      waits,
      owner,
      interval: timed.has(step),
      inputs: inputs.map((input) => ({ ...endpoint(input), when: input.when })),
      outputs: outputs.map(({ reading, coverage }) => ({
        target: reading,
        coverage: coverage && { start: coverage.start, end: coverage.end },
      })),
    };
    if ("send" in rule)
      work.push({
        ...details,
        kind: "contribution",
        to: rule.path.to,
        from: rule.path.from,
      });
    else
      work.push({
        ...details,
        kind:
          "evaluate" in rule
            ? "calculation"
            : rule.receiving
              ? "receiver"
              : "evolution",
      });
  }
  return { members, connections, work, responses };
}
