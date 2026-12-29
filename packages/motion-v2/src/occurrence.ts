import { Unsupported } from "./provision.js";
import type { Outcome } from "./outcome.js";
import type { Identity, Events, Transformation } from "./access.js";
import type { Tick, Interval } from "./description.js";
import type { Applied } from "./contribution.js";
import type { MaterialTransfer, AcceptedBindings } from "./material.js";
import { observation, type TimedOccurrence } from "./evolution.js";
import type { Scalar } from "./values.js";

type Movement = Applied | MaterialTransfer;
export type Transfer = Movement & {
  readonly id: symbol;
  readonly interval: Interval;
  readonly revision: number;
};
// A trace links to the transfer in the caller's report. The report keeps
// the actual amount, which can have a domain-specific storage policy.
export type TransferLink = { readonly id: symbol } & (
  | Pick<Extract<Transfer, { kind: "contribution" }>, "kind" | "origin">
  | Pick<Exclude<Transfer, { kind: "contribution" }>, "kind" | "solver">
);
export function issued() {
  return {
    occurrences: [] as Occurrence[],
    retirements: [] as Retirement[],
    transfers: [] as TransferLink[],
  };
}
export type Issued = ReturnType<typeof issued>;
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

export type Readers<E extends readonly Scalar[]> = {
  readonly [K in keyof E]: Cursor<E[K]>;
};
export interface SavedReader {
  origins: Array<Identity<symbol>>;
  waiting: Delivery[];
}
// Preserve sharing when two positions refer to one cursor or two readers
// have the same unread occurrence. Each conversion belongs to one branch.
function distinct<T extends object, R extends object>(convert: (key: T) => R) {
  let copies: Map<T, R> | undefined;
  return (key: T) => {
    const existing = copies?.get(key);
    if (existing) return existing;
    const value = convert(key);
    (copies ??= new Map()).set(key, value);
    return value;
  };
}

interface Reader {
  rank: Map<Identity<symbol>, number>;
  waiting: Delivery[];
}
function subscription(
  reader: Reader,
  stop: ((cursor: Cursor<Scalar>) => void) | undefined,
): Cursor<Scalar> {
  const { rank } = reader;
  const cursor = {
    unsubscribe() {
      stop?.(cursor);
      stop = undefined;
      rank.clear();
      reader.waiting = [];
    },
    read() {
      const facts = reader.waiting;
      reader.waiting = [];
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
  };

  return cursor;
}
export function streams() {
  const active = new WeakMap<Cursor<Scalar>, Reader>();
  let subscribers: Map<Identity<symbol>, Set<Reader>> | undefined;
  function listen(
    rank: Reader["rank"],
    waiting: Delivery[],
    emits?: (id: object) => boolean,
  ): Cursor<Scalar> {
    subscribers ??= new Map();
    const reader = { rank, waiting };
    for (const origin of rank.keys()) {
      if (emits && !emits(origin)) continue;
      let readers = subscribers.get(origin);
      if (!readers) subscribers.set(origin, (readers = new Set()));
      readers.add(reader);
    }
    const cursor = subscription(reader, (self) => {
      active.delete(self);
      for (const origin of rank.keys()) {
        const remaining = subscribers?.get(origin);
        if (remaining?.delete(reader) && remaining.size === 0)
          subscribers?.delete(origin);
      }
    });
    active.set(cursor, reader);
    return cursor;
  }
  function retire(
    origin: Identity<symbol>,
    cause: Retirement["cause"],
    revision: number,
    tick: Tick,
    facts?: Issued,
  ) {
    const readers = subscribers?.get(origin);
    if (!readers && !facts) return;
    const final: Retirement = Object.freeze({
      kind: "retirement",
      cause,
      origin,
      id: Symbol(),
      tick,
      revision,
    });
    facts?.retirements.push(final);
    if (readers) for (const reader of readers) reader.waiting.push(final);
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

      return {
        accepted: true,
        revision,
        result: listen(rank, []) as Cursor<E>,
      };
    },
    capture(cursors: ReadonlyArray<Cursor<Scalar>>): SavedReader[] {
      return cursors.map(
        distinct((cursor: Cursor<Scalar>) => {
          const reader = active.get(cursor);
          if (!reader)
            throw new Unsupported(
              cursor,
              "expected a subscribed simulation reader",
            );
          return {
            origins: [...reader.rank.keys()],
            waiting: reader.waiting.slice(),
          };
        }),
      );
    },
    restore(
      saved: readonly SavedReader[],
      binding: (key: Identity<symbol>) => Identity<symbol>,
      emits: (id: object) => boolean,
    ) {
      const rebind = distinct((fact: Delivery) =>
        Object.freeze({ ...fact, origin: binding(fact.origin) }),
      );
      return saved.map(
        distinct(({ origins, waiting }: SavedReader) => {
          const rank = new Map(origins.map((id, i) => [binding(id), i]));
          return listen(rank, waiting.map(rebind), emits);
        }),
      );
    },
    recording() {
      return recording((event) => {
        const readers = subscribers?.get(event.origin);
        if (readers) for (const reader of readers) reader.waiting.push(event);
      });
    },
    dispose(
      revision: number,
      tick: Tick,
      observer?: { facts: Issued; producers: ReadonlyArray<Identity<symbol>> },
    ) {
      const origins = observer?.producers ?? subscribers?.keys();
      if (origins)
        for (const origin of origins)
          retire(origin, "disposed", revision, tick, observer?.facts);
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
    facts?: Issued,
    sample?: unknown,
  ) {
    const fact = Object.freeze({
      ...(sample === undefined ? {} : { [observation]: sample }),
      kind: "occurrence" as const,
      origin,
      offset,
      payload,
      id: Symbol(),
      tick,
      revision,
    });
    occurrences.push(fact);
    facts?.occurrences.push(fact);
    publish(fact);
  }
  return {
    emit,
    record(
      evidence: Evidence,
      interval: Interval,
      revision: number,
      facts?: Issued,
    ) {
      const tick = interval.end;
      for (const entry of evidence.returned)
        bindings.push({ ...entry, revision, interval });
      // The accepted report takes ownership of the staged emissions. Execution
      // order is causal, while the host requests declaration order for ties.
      const emissions = evidence.emissions.sort(
        (a, b) => byInstant(a, b) || a.position - b.position,
      );
      for (const movement of evidence.transfers) {
        const id = Symbol();
        if (movement.kind === "contribution") Object.freeze(movement.origin);
        transfers.push({ ...movement, id, interval, revision });
        facts?.transfers.push(
          movement.kind === "contribution"
            ? { id, kind: movement.kind, origin: movement.origin }
            : { id, kind: movement.kind, solver: movement.solver },
        );
      }
      for (const entry of emissions) {
        emit(
          entry.origin,
          tick,
          entry.offset,
          entry.payload,
          revision,
          facts,
          entry[observation],
        );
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
