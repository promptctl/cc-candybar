import type { Identity } from "./access.js";
import type { Span } from "./coverage.js";
import type { Use } from "./requirements.js";
import type { Calculation } from "./order.js";

interface Endpoint<W extends symbol> {
  readonly role: PropertyKey;
  readonly endpoint: Identity<W>;
}

export interface Inspection<W extends symbol> {
  readonly members: ReadonlyArray<{
    readonly id: Identity<W>;
    readonly kind: "value" | "producer" | "query" | "link";
  }>;
  readonly connections: ReadonlyArray<
    Endpoint<W> & { readonly owner: Identity<W>; readonly exclusive: boolean }
  >;
  readonly work: ReadonlyArray<Installed<W>>;
}

export type Installed<W extends symbol> = {
  readonly owner: Identity<W>;
  readonly interval: boolean;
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
export function inspect<W extends symbol>(
  members: Inspection<W>["members"],
  uses: Iterable<Use<W>>,
  steps: ReadonlyMap<Identity<W>, Calculation<W>>,
  timed: ReadonlySet<Calculation<W>>,
): Inspection<W> {
  const connections = [];
  for (const { owner, role, reading, exclusive } of uses)
    if (!steps.has(owner))
      connections.push({ owner, role, endpoint: reading, exclusive });
  const work: Installed<W>[] = [];
  for (const step of steps.values()) {
    const { owner, inputs, outputs, rule } = step;
    const details = {
      owner,
      interval: timed.has(step),
      inputs: inputs.map(({ role, reading, when }) => ({
        role,
        endpoint: reading,
        when,
      })),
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
  return { members, connections, work };
}
