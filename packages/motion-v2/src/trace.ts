import {
  type Identity,
  type Read,
  type Reading,
  type registry,
} from "./access.js";
import { differs, type InputAt } from "./input.js";
import {
  issued,
  type Occurrence,
  type TransferLink,
  type Retirement,
} from "./occurrence.js";
import type { Interval } from "./description.js";
import type { Outcome } from "./outcome.js";
import type { Request } from "./schedule.js";
import { selectReadings, subscription, type Subscription } from "./watch.js";
import type { AssignmentRecord } from "./writes.js";

export type Cause<W extends symbol> =
  | { readonly kind: "edit" | "calculation" | "dispose" }
  | { readonly kind: "interval"; readonly interval: Interval }
  | { readonly kind: "response"; readonly controller: object }
  | {
      readonly kind: Request<W>["kind"];
      readonly owner: Identity<W>;
      readonly cause: string;
    };
interface Change<W extends symbol> {
  readonly submissions: ReadonlyArray<{
    readonly source: string;
    readonly to: Identity<W>;
  }>;
  readonly occurrences: readonly Occurrence[];
  readonly transfers: readonly TransferLink[];
  readonly retirements: readonly Retirement[];
  readonly assignments: ReadonlyArray<AssignmentRecord<W>>;
  readonly withdrawals: ReadonlyArray<{
    readonly target: Identity<W>;
    readonly owner?: Identity<W>;
  }>;
  readonly evaluated: ReadonlyArray<Identity<W>>;
}
export interface Trace<W extends symbol> extends Change<W> {
  readonly revision: number;
  readonly cause: Cause<W>;
  readonly changed: readonly number[];
}
export type TraceChanges<W extends symbol, Stamp extends object> = (
  inputs: ReadonlyArray<InputAt<W, unknown, "accepted">>,
  notify: (trace: Trace<W> & Stamp) => void,
) => Outcome<Subscription>;

type Signal<W extends symbol> = Omit<Trace<W>, "changed">;
export function traces<W extends symbol>(
  members: ReturnType<typeof registry<W>>,
) {
  type Listener = (signal: Signal<W>) => void;
  interface Reader {
    prepare: (
      writes: ReadonlyMap<Reading<W, unknown>, Read<unknown>>,
      retiring: ReadonlySet<Identity<W>>,
    ) => void;
    send: Listener;
    stop: () => void;
  }
  const readers = new Set<Reader>();
  function register<Stamp extends object>(
    stamp: () => Stamp,
    revision: () => number,
  ): TraceChanges<W, Stamp> {
    return function trace(inputs, notify) {
      const interests = selectReadings(inputs, members, revision());
      if (!interests.accepted) return interests;
      let selected = interests.result.map((use) => ({ ...use, owner: trace }));
      let changed: number[] = [];
      const { handle, check, fail } = subscription(() => {
        readers.delete(reader);
      });
      const reader: Reader = {
        stop: handle.unsubscribe,
        prepare(writes, retiring) {
          changed = [];
          try {
            if (retiring.size)
              selected = selected.filter((use) => !retiring.has(use.reading));
            for (const use of selected) {
              const next = writes.get(use.reading);
              if (
                next &&
                differs(
                  use,
                  () => members.sample(use)(),
                  () => next.read(),
                  check,
                )
              )
                changed.push(use.index);
            }
          } catch (error) {
            fail(error);
          }
        },
        send(signal) {
          try {
            notify({
              ...signal,
              ...stamp(),
              changed: signal.cause.kind === "dispose" ? [] : changed,
            });
          } catch (error) {
            fail(error);
          }
        },
      };
      readers.add(reader);
      return { accepted: true, result: handle, revision: revision() };
    };
  }
  function publish(signal: Signal<W>) {
    for (const { origin, coverage } of signal.assignments) {
      if (origin) Object.freeze(origin);
      if (coverage) Object.freeze(coverage);
    }
    for (const batch of [
      signal.assignments,
      signal.submissions,
      signal.occurrences,
      signal.retirements,
      signal.transfers,
      signal.withdrawals,
      signal.evaluated,
    ]) {
      for (const item of batch) Object.freeze(item);
      Object.freeze(batch);
    }
    Object.freeze(signal.cause);
    for (const reader of readers) reader.send(signal);
  }
  return {
    register,
    get active() {
      return readers.size > 0;
    },
    prepare(
      writes: ReadonlyMap<Reading<W, unknown>, Read<unknown>>,
      retiring: ReadonlySet<Identity<W>>,
    ) {
      for (const reader of readers) reader.prepare(writes, retiring);
    },
    publish,
    disposal() {
      const live = members.identities();
      const withdrawals = live.map(({ id }) => ({ target: id }));
      const producers = live
        .filter((m) => m.kind === "producer")
        .map((m) => m.id);
      const facts = issued();
      return {
        facts,
        producers,
        deliver(revision: number) {
          publish({
            revision,
            cause: { kind: "dispose" },
            ...facts,
            submissions: [],
            assignments: [],
            evaluated: [],
            withdrawals,
          });
          for (const reader of readers) reader.stop();
        },
      };
    },
  };
}
