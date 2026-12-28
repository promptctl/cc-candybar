import type { Outcome } from "./outcome.js";
import type { Identity, Events, Transformation } from "./access.js";
import type { Tick, Interval } from "./description.js";
import type { Applied } from "./contribution.js";
import type { MaterialTransfer, AcceptedBindings } from "./material.js";
import type { Scalar } from "./values.js";

type Movement = Applied | MaterialTransfer;
export type Transfer = Movement & {
  readonly id: symbol;
  readonly interval: Interval;
  readonly revision: number;
};
export interface Evidence {
  readonly returned: readonly AcceptedBindings[];
  readonly emissions: Emission[];
  readonly transfers: readonly Movement[];
}

export interface Emission {
  readonly origin: Identity<symbol>;
  readonly position: number;
  readonly payloads: readonly Scalar[];
}
export interface Occurrence<E extends Scalar = Scalar> {
  readonly origin: Identity<symbol>;
  readonly payload: E;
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

export type Producers<W extends symbol> = readonly [
  Events<W, Scalar>,
  ...Events<W, Scalar>[],
];
export type Payload<P> =
  P extends Events<symbol, infer E extends Scalar> ? E : never;
export interface Cursor<E extends Scalar> {
  read(): ReadonlyArray<Occurrence<E>>;
}

export function streams() {
  interface Reader {
    waiting: Occurrence[];
  }
  let subscribers: Map<object, Set<Reader>> | undefined;
  return {
    subscribe<const P extends Producers<symbol>>(
      sources: P,
      emits: (target: object) => boolean,
      revision: number,
    ): Outcome<Cursor<Payload<P[number]>>> {
      type E = Payload<P[number]>;
      if (!sources.length)
        return {
          accepted: false,
          target: sources,
          cause: "missing producer",
          role: 0,
          revision,
        };
      const rank = new Map<object, number>();
      for (const [i, source] of sources.entries()) {
        if (!source || !emits(source))
          return {
            accepted: false,
            target: source ?? sources,
            role: i,
            cause: "missing producer",
            revision,
          };
        if (rank.has(source))
          return {
            accepted: false,
            target: source,
            role: i,
            cause: "duplicate role",
            revision,
          };
        rank.set(source, i);
      }

      subscribers ??= new Map();
      const reader: Reader = { waiting: [] };
      for (const origin of rank.keys()) {
        let readers = subscribers.get(origin);
        if (!readers) subscribers.set(origin, (readers = new Set()));
        readers.add(reader);
      }
      return {
        accepted: true,
        revision,
        result: {
          read() {
            const facts = reader.waiting as Array<Occurrence<E>>;
            reader.waiting = [];
            // Stable ties preserve producer-local sequence. The host has a different order.
            if (rank.size > 1)
              facts.sort(
                (a, b) =>
                  a.revision - b.revision ||
                  a.tick.value - b.tick.value ||
                  rank.get(a.origin)! - rank.get(b.origin)!,
              );
            return facts;
          },
        },
      };
    },
    recording() {
      return recording((event) => {
        const readers = subscribers?.get(event.origin);
        if (readers) for (const reader of readers) reader.waiting.push(event);
      });
    },
    dispose() {
      subscribers = undefined;
    },
  };
}

function recording(publish: (event: Occurrence) => void) {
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
      // The accepted report takes ownership of the staged emissions. Execution
      // order is causal, while the host requests declaration order for ties.
      const emissions = evidence.emissions.sort(
        (a, b) => a.position - b.position,
      );
      for (const movement of evidence.transfers)
        transfers.push({ ...movement, id: Symbol(), interval, revision });
      for (const { origin, payloads } of emissions)
        for (const payload of payloads) {
          const fact = Object.freeze({
            origin,
            payload,
            id: Symbol(),
            tick,
            revision,
          });
          occurrences.push(fact);
          publish(fact);
        }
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
