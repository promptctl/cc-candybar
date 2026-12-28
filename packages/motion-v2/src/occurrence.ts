import type { Outcome } from "./outcome.js";
import type { Identity } from "./access.js";
import type { Tick } from "./description.js";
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
};

export function recording() {
  const occurrences: Occurrence[] = [];
  return {
    record(emissions: readonly Emission[], tick: Tick, revision: number) {
      for (const { origin, payloads } of emissions)
        for (const payload of payloads)
          occurrences.push({ origin, payload, id: Symbol(), tick, revision });
    },
    report(outcome: Outcome<undefined>): Report {
      return { ...outcome, occurrences };
    },
  };
}
