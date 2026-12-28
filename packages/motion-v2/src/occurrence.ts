import type { Outcome } from "./outcome.js";
import type { Identity, Events, Transformation } from "./access.js";
import type { Tick, Interval } from "./description.js";
import type { Applied } from "./contribution.js";
import type { MaterialTransfer, AcceptedBindings } from "./material.js";
import type { TimedOccurrence } from "./evolution.js";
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

export interface Emission extends TimedOccurrence {
  readonly origin: Identity<symbol>;
  readonly position: number;
}
interface Fact {
  readonly origin: Identity<symbol>;
  readonly id: symbol;
  readonly tick: Tick;
  readonly revision: number;
}

export interface Occurrence<E extends Scalar = Scalar>
  extends Fact, TimedOccurrence<E> {
  readonly kind: "occurrence";
}
export interface Retirement extends Fact {
  readonly kind: "retirement";
  readonly cause: "withdrawn" | "disposed";
  readonly payload?: never;
  readonly offset?: never;
}
export type Delivery<E extends Scalar = Scalar> = Occurrence<E> | Retirement;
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
  ...Array<Events<W, Scalar>>,
];
export type Payload<P> =
  P extends Events<symbol, infer E extends Scalar> ? E : never;
export interface Cursor<E extends Scalar> {
  read(): ReadonlyArray<Delivery<E>>;
  unsubscribe(): void;
}

// Every instant in the accepted interval precedes retirement. Ties are
// settled by each reader, with stable order within a single producer.
function byInstant(
  a: TimedOccurrence | Retirement,
  b: TimedOccurrence | Retirement,
) {
  if (!a.offset) return b.offset ? 1 : 0;
  return b.offset ? a.offset.value - b.offset.value : -1;
}

export function streams() {
  interface Reader {
    waiting: Delivery[];
  }
  let subscribers: Map<Identity<symbol>, Set<Reader>> | undefined;
  function retire(
    origin: Identity<symbol>,
    cause: Retirement["cause"],
    revision: number,
    tick: Tick,
  ) {
    const readers = subscribers?.get(origin);
    if (!readers) return;
    const final: Retirement = Object.freeze({
      kind: "retirement",
      cause,
      origin,
      id: Symbol(),
      tick,
      revision,
    });
    for (const reader of readers) reader.waiting.push(final);
    subscribers?.delete(origin);
  }
  return {
    retire,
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
      const rank = new Map<Identity<symbol>, number>();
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
          unsubscribe() {
            for (const origin of rank.keys()) {
              const remaining = subscribers?.get(origin);
              if (remaining?.delete(reader) && remaining.size === 0)
                subscribers?.delete(origin);
            }
            rank.clear();
            reader.waiting = [];
          },
          read() {
            const facts = reader.waiting as Array<Delivery<E>>;
            reader.waiting = [];
            // Stable ties preserve producer-local sequence. The host has a different order.
            if (rank.size > 1)
              facts.sort(
                (a, b) =>
                  a.revision - b.revision ||
                  a.tick.value - b.tick.value ||
                  byInstant(a, b) ||
                  rank.get(a.origin)! - rank.get(b.origin)!,
              );
            for (const fact of facts)
              if (fact.kind === "retirement") rank.delete(fact.origin);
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
    dispose(revision: number, tick: Tick) {
      if (subscribers)
        for (const origin of subscribers.keys())
          retire(origin, "disposed", revision, tick);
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
  function emit(
    origin: Occurrence["origin"],
    tick: Tick,
    offset: Occurrence["offset"],
    payload: Scalar,
    revision: number,
  ) {
    const fact = Object.freeze({
      kind: "occurrence" as const,
      origin,
      offset,
      payload,
      id: Symbol(),
      tick,
      revision,
    });
    occurrences.push(fact);
    publish(fact);
  }
  return {
    emit,
    record(evidence: Evidence, interval: Interval, revision: number) {
      const tick = interval.end;
      for (const entry of evidence.returned)
        bindings.push({ ...entry, revision, interval });
      // The accepted report takes ownership of the staged emissions. Execution
      // order is causal, while the host requests declaration order for ties.
      const emissions = evidence.emissions.sort(
        (a, b) => byInstant(a, b) || a.position - b.position,
      );
      for (const movement of evidence.transfers)
        transfers.push({ ...movement, id: Symbol(), interval, revision });
      for (const { origin, offset, payload } of emissions) {
        emit(origin, tick, offset, payload, revision);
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
