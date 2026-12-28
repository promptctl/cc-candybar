import type { Outcome } from "./outcome.js";
import type { Identity } from "./access.js";
import type { Tick, Interval } from "./description.js";
import type { Applied, Transfer } from "./contribution.js";
export interface Evidence {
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
  readonly occurrences: readonly Occurrence[];
  readonly transfers: readonly Transfer[];
};

export function recording() {
  const occurrences: Occurrence[] = [];
  const transfers: Transfer[] = [];
  return {
    record(evidence: Evidence, interval: Interval, revision: number) {
      const tick = interval.end;
      const { emissions } = evidence;
      for (const movement of evidence.transfers)
        transfers.push({ ...movement, id: Symbol(), interval, revision });
      for (const { origin, payloads } of emissions)
        for (const payload of payloads)
          occurrences.push({ origin, payload, id: Symbol(), tick, revision });
    },
    report(outcome: Outcome<undefined>): Report {
      return { ...outcome, occurrences, transfers };
    },
  };
}
