import type { Evidence, Trace } from "./inspection.js";
import { type Events, Emission, type Tick } from "./description.js";
import type { Admission, Rejection, Outcome } from "./binding.js";

interface Publication {
  readonly revision: number;
  readonly tick: Tick;
}
export interface Retirement extends Publication {
  readonly kind: "retired";
  readonly subject: Admission;
  readonly cause: string;
}

export interface Sample<T> extends Publication {
  readonly kind: "value";
  readonly value: T;
}

export interface Occurrence<T> extends Publication {
  readonly kind: "event";
  readonly identity: symbol;
  readonly producer: Admission;
  readonly sequence: number;
  readonly offsetNs: bigint;
  readonly value: T;
}

export interface Cursor<T> {
  readonly take: () => ReadonlyArray<Occurrence<T> | Retirement>;
  readonly unsubscribe: () => void;
}

type Entry = Occurrence<Emission>;
type Batch = Map<Admission, Entry[]>;
export interface Unread {
  readonly stream: object;
  readonly live: readonly Admission[];
  readonly pending: ReadonlyArray<Entry | Retirement>;
}

function physicalTime(a: Pick<Entry, "offsetNs">, b: Pick<Entry, "offsetNs">) {
  return a.offsetNs < b.offsetNs ? -1 : a.offsetNs > b.offsetNs ? 1 : 0;
}

// [LAW:one-source-of-truth] Producer-local sequence and identity belong
// to the fact, while tie order belongs to the consumer merging streams.
export function emissions() {
  const staged: Array<{
    producer: Admission;
    value: Emission;
    offsetNs: bigint;
  }> = [];
  function emit(
    producer: Admission,
    value: Emission,
    offsetNs: bigint,
  ): Rejection | undefined {
    // Object.assign retains the nominal type but drops the capture method.
    if (!(value instanceof Emission))
      return {
        accepted: false,
        target: producer,
        requirement: "captured event",
        cause: "invalid emission",
      };
    staged.push({ producer, value, offsetNs });
    return undefined;
  }
  function publish(publication: Publication) {
    const batch: Batch = new Map();
    for (const { producer, value, offsetNs } of staged) {
      const entries = batch.get(producer) ?? [];
      entries.push({
        ...publication,
        kind: "event",
        producer,
        value,
        offsetNs,
        identity: Symbol(),
        sequence: entries.length,
      });
      batch.set(producer, entries);
    }
    return batch;
  }
  return { publish, emit };
}

type Watch = (at: Publication, retirement?: Retirement) => void;
type Deliver = (batch: Batch, retired: Map<Admission, Retirement>) => void;

// [LAW:one-way-deps] An observation can follow a live identity without
// keeping it alive, imposing a graph edge or requesting a simulation step.
function subscriptions<T>() {
  const bySubject = new Map<Admission, Set<T>>();
  function add(subjects: Iterable<Admission>, listener: T) {
    const live = new Set(subjects);
    for (const ref of live) {
      const listeners = bySubject.get(ref) ?? new Set<T>();
      listeners.add(listener);
      bySubject.set(ref, listeners);
    }
    function remove(ref: Admission) {
      live.delete(ref);
      const listeners = bySubject.get(ref)!;
      listeners.delete(listener);
      if (!listeners.size) bySubject.delete(ref);
    }
    return { live, remove, stop: () => live.forEach(remove) };
  }
  function select(...groups: Array<Iterable<Admission>>) {
    const found = new Set<T>();
    for (const group of groups)
      for (const ref of group)
        for (const listener of bySubject.get(ref) ?? []) found.add(listener);
    return found;
  }
  return {
    add,
    select,
    get active() {
      return bySubject.size > 0;
    },
  };
}

export function observations(inputPending: () => boolean) {
  // [LAW:effects-at-boundaries] A response is a new edit. If its own
  // observers respond, they join the tail of this dispatch in turn.
  const responses: Array<(stop?: Rejection) => void> = [];
  let draining = false;
  let listening = false;
  const errors: unknown[] = [];
  function notify(callback: () => void) {
    listening = true;
    try {
      callback();
    } catch (error) {
      errors.push(error);
    } finally {
      listening = false;
    }
  }
  // An earlier timed edit can refuse and resume on a later host call.
  // Only a published repair or cancellation can unblock its successors.
  function drain(stop?: Rejection) {
    if (!responses.length || draining || (!stop && inputPending())) return;
    draining = true;
    try {
      for (const finish of responses) finish(stop);
    } finally {
      responses.length = 0;
      draining = false;
    }
  }
  function respond<T>(apply: () => Outcome<T>): Promise<Outcome<T>> {
    if (!listening)
      return Promise.resolve({
        accepted: false,
        target: "world",
        requirement: "observation delivery",
        cause: "no active observation",
      });
    return new Promise((resolve, reject) => {
      responses.push((stop) => {
        try {
          resolve(stop ?? apply());
        } catch (error) {
          reject(error);
        }
      });
    });
  }
  function reported<T>(result: Outcome<T>): Outcome<T> {
    if (!errors.length) return result;
    return {
      ...result,
      observationError: new AggregateError(
        errors.splice(0),
        "observation failed",
      ),
    };
  }
  const watches =
    subscriptions<
      (at: Publication, ends: Map<Admission, Retirement>) => void
    >();
  const cursors = subscriptions<Deliver>();
  const readers = new WeakMap<Cursor<unknown>, () => Unread>();

  function cursor<T>(
    events: Events<T>,
    producers: readonly Admission[],
  ): Cursor<T> | Rejection {
    if (!producers.length || new Set(producers).size !== producers.length)
      return {
        accepted: false,
        target: "world",
        requirement: "producer order",
        cause: "ambiguous merge",
      };
    return listen<T>(events, producers, []);
  }
  function listen<T>(
    stream: object,
    producers: readonly Admission[],
    pending: Array<Entry | Retirement>,
  ): Cursor<T> {
    const { live, remove, stop } = cursors.add(producers, (batch, retired) => {
      const found: Entry[] = [];
      for (const ref of live)
        for (const entry of batch.get(ref) ?? [])
          if (entry.value.stream === stream) found.push(entry);
      // The set visits producers in declared order, then each batch in
      // local order. A stable time sort retains exactly those ties.
      found.sort(physicalTime);
      for (const event of found) pending.push(event);
      // All the final facts are available before the retirement.
      for (const ref of live) {
        const end = retired.get(ref);
        if (end) {
          pending.push(end);
          remove(ref);
        }
      }
    });
    const reader: Cursor<T> = {
      take() {
        const result = pending.map((entry) =>
          entry.kind === "retired"
            ? entry
            : { ...entry, value: entry.value.read() as T },
        );
        pending.length = 0;
        return result;
      },
      unsubscribe() {
        readers.delete(reader);
        stop();
        pending.length = 0;
      },
    };
    readers.set(reader, () => ({
      stream,
      live: [...live],
      pending: [...pending],
    }));
    return reader;
  }

  function saveReaders() {
    const saved = new Map<Cursor<unknown>, Unread>();
    return (reader: Cursor<unknown>) => {
      const unread = saved.get(reader) ?? readers.get(reader)?.();
      if (unread) saved.set(reader, unread);
      return unread;
    };
  }

  function restoreReaders(ref: (old: Admission) => Admission) {
    const terminal = new Map<Retirement, Retirement>();
    const restored = new Map<Unread, Cursor<unknown>>();
    return (saved: Unread) => {
      const prior = restored.get(saved);
      if (prior) return prior;
      const reader = listen(
        saved.stream,
        saved.live.map(ref),
        saved.pending.map((entry) => {
          if (entry.kind === "event")
            return { ...entry, producer: ref(entry.producer) };
          const end =
            terminal.get(entry) ??
            Object.freeze({ ...entry, subject: ref(entry.subject) });
          terminal.set(entry, end);
          return end;
        }),
      );
      restored.set(saved, reader);
      return reader;
    };
  }

  function watch(
    inputs: readonly Admission[],
    listener: Watch,
    initial: Publication,
  ) {
    const { live, stop } = watches.add(inputs, (at, retiring) => {
      if (!live.size) return;
      for (const ref of inputs) {
        const end = retiring.get(ref);
        if (end) {
          stop();
          listener(at, end);
          return;
        }
      }
      listener(at);
    });
    notify(() => listener(initial));
    drain();
    return stop;
  }

  const traces = new Set<(trace: Trace) => void>();
  function trace(listener: (trace: Trace) => void) {
    const send = (data: Trace) => listener(data);
    traces.add(send);
    return () => {
      traces.delete(send);
    };
  }

  function publish(
    at: Publication,
    values: Iterable<Admission>,
    facts: ReturnType<typeof emissions> | undefined,
    causes: ReadonlyMap<Admission, string>,
    details?: Evidence,
  ) {
    if (!details && !watches.active && !cursors.active) return drain();
    const retiring = new Map<Admission, Retirement>();
    for (const [subject, cause] of causes)
      retiring.set(
        subject,
        Object.freeze({ ...at, kind: "retired", subject, cause }),
      );
    if (cursors.active || details) {
      const batch: Batch = facts?.publish(at) ?? new Map();
      for (const deliver of cursors.select(batch.keys(), causes.keys()))
        deliver(batch, retiring);
      if (details) {
        const occurrences = Array.from(batch.values()).flatMap((entries) =>
          entries.map(({ value, ...event }) => Object.freeze(event)),
        );
        const evidence = Object.freeze({
          ...details,
          ...at,
          retirements: Object.freeze([...retiring.values()]),
          occurrences: Object.freeze(occurrences.sort(physicalTime)),
        });
        for (const listener of [...traces])
          if (traces.has(listener)) notify(() => listener(evidence));
        if (details.origin.kind === "dispose") traces.clear();
      }
    }
    if (watches.active) {
      const listeners = watches.select(values, causes.keys());
      for (const listener of listeners) notify(() => listener(at, retiring));
    }
    drain();
  }
  return {
    cursor,
    restoreReaders,
    saveReaders,
    get pending() {
      return responses.length > 0;
    },
    watch,
    publish,
    respond,
    reported,
    drain,
    trace,
    get tracing() {
      return traces.size > 0;
    },
  };
}
