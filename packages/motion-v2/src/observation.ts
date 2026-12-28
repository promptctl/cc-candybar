import { Events, type Emission, type Tick } from "./description.js";
import type { Admission } from "./binding.js";
import { type Rejection } from "./binding.js";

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

// [LAW:one-source-of-truth] Producer-local sequence and identity belong
// to the fact, while tie order belongs to the consumer merging streams.
export function emissions() {
  const staged: Array<{
    producer: Admission;
    value: Emission;
    offsetNs: bigint;
  }> = [];
  function emit(producer: Admission, value: Emission, offsetNs: bigint) {
    staged.push({ producer, value, offsetNs });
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
  return { add, select };
}

export function observations() {
  const watches =
    subscriptions<
      (at: Publication, ends: Map<Admission, Retirement>) => void
    >();
  const cursors = subscriptions<Deliver>();

  function cursor<T>(
    events: Events<T>,
    producers: readonly Admission[],
  ): Cursor<T> | Rejection {
    const ranks = new Map(producers.map((ref, index) => [ref, index]));
    if (!ranks.size || ranks.size !== producers.length)
      return {
        accepted: false,
        target: "world",
        requirement: "producer order",
        cause: "ambiguous merge",
      };
    const pending: Array<Entry | Retirement> = [];
    const { live, remove, stop } = cursors.add(producers, (batch, retired) => {
      const found: Entry[] = [];
      for (const ref of live)
        for (const entry of batch.get(ref) ?? [])
          if (Events.matches(events, entry.value)) found.push(entry);
      found.sort((a, b) =>
        a.offsetNs < b.offsetNs
          ? -1
          : a.offsetNs > b.offsetNs
            ? 1
            : ranks.get(a.producer)! - ranks.get(b.producer)! ||
              a.sequence - b.sequence,
      );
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
    return {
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
        stop();
        pending.length = 0;
      },
    };
  }

  function watch(inputs: readonly Admission[], listener: Watch) {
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
    return stop;
  }

  function publish(
    at: Publication,
    values: Iterable<Admission>,
    batch: Batch,
    causes: ReadonlyMap<Admission, string>,
    notify: (callback: () => void) => void,
  ) {
    const retiring = new Map<Admission, Retirement>();
    for (const [subject, cause] of causes)
      retiring.set(
        subject,
        Object.freeze({ ...at, kind: "retired", subject, cause }),
      );
    for (const deliver of cursors.select(batch.keys(), causes.keys()))
      deliver(batch, retiring);
    for (const listener of watches.select(values, causes.keys()))
      notify(() => listener(at, retiring));
  }
  return { cursor, watch, publish };
}
