import type { Outcome } from "./outcome.js";
import type { Identity, Transformation, Lifetime } from "./access.js";
import type { Tick, Interval } from "./description.js";
import type { Applied, Transfer } from "./contribution.js";
export interface AcceptedBindings {
  readonly owner: Identity<symbol>;
  readonly bindings: ReadonlyArray<Lifetime<symbol>>;
}
export interface Evidence {
  readonly returned: readonly AcceptedBindings[];
  readonly emissions: readonly Emission[];
  readonly transfers: readonly Applied[];
}
import type { Scalar } from "./values.js";

export interface Emission {
  readonly origin: Identity<symbol>;
  readonly position: number;
  readonly payloads: readonly Scalar[];
}
export interface Occurrence {
  readonly origin: Identity<symbol>;
  readonly payload: Scalar;
  readonly id: symbol;
  readonly tick: Tick;
  readonly revision: number;
}

export type Report = Outcome<undefined> & {
  readonly bindings: <R>(owner: Transformation<symbol, R>) => ReadonlyArray<{
    readonly interval: Interval;
    readonly revision: number;
    readonly result: Exclude<R, undefined>;
  }>;
  readonly occurrences: readonly Occurrence[];
  readonly transfers: readonly Transfer[];
};

export function recording() {
  const occurrences: Occurrence[] = [];
  const transfers: Transfer[] = [];
  const bindings: Array<
    AcceptedBindings & { revision: number; interval: Interval }
  > = [];
  return {
    record(evidence: Evidence, interval: Interval, revision: number) {
      const tick = interval.end;
      for (const entry of evidence.returned)
        bindings.push({ ...entry, revision, interval });
      const { emissions } = evidence;
      for (const movement of evidence.transfers)
        transfers.push({ ...movement, id: Symbol(), interval, revision });
      for (const { origin, payloads } of emissions)
        for (const payload of payloads)
          occurrences.push({ origin, payload, id: Symbol(), tick, revision });
    },
    report(outcome: Outcome<undefined>): Report {
      return {
        ...outcome,
        occurrences,
        transfers,
        bindings<R>(owner: Transformation<symbol, R>) {
          return bindings
            .filter((entry) => entry.owner === owner)
            .map(({ interval, revision, bindings }) => ({
              interval,
              revision,
              result: bindings as Exclude<R, undefined>,
            }));
        },
      };
    },
  };
}
