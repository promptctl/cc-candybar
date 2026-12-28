import {
  Local,
  type Identity,
  type Read,
  type Reading,
  type registry,
} from "./access.js";
import { differs, resolveInput, type InputAt } from "./input.js";
import type { Interval } from "./description.js";
import type { Outcome } from "./outcome.js";
import type { Request } from "./schedule.js";
import { subscription, type Subscription } from "./watch.js";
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
      const selected: Array<
        NonNullable<ReturnType<typeof resolveInput<W>>> & {
          index: number;
          owner: object;
        }
      > = [];
      const count = inputs.length;
      for (let index = 0; index < count; index++) {
        const input = inputs[index];
        const use =
          input &&
          resolveInput(input, (source) =>
            source instanceof Local ? undefined : source,
          );
        if (!use || use.when !== "accepted" || !members.value(use.reading))
          return {
            accepted: false,
            cause: "inactive endpoint",
            target: use?.reading ?? input ?? inputs,
            role: index,
            revision: revision(),
          };
        selected.push({ ...use, index, owner: trace });
      }
      let changed: number[] = [];
      const { handle, check, fail } = subscription(() => {
        readers.delete(reader);
      });
      const reader: Reader = {
        stop: handle.unsubscribe,
        prepare(writes, retiring) {
          changed = [];
          try {
            for (const use of selected) {
              const next = writes.get(use.reading);
              if (
                next &&
                !retiring.has(use.reading) &&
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
    publish(signal: Signal<W>) {
      for (const { origin, coverage } of signal.assignments) {
        if (origin) Object.freeze(origin);
        if (coverage) Object.freeze(coverage);
      }
      for (const batch of [
        signal.assignments,
        signal.withdrawals,
        signal.evaluated,
      ]) {
        for (const item of batch) Object.freeze(item);
        Object.freeze(batch);
      }
      Object.freeze(signal.cause);
      for (const reader of readers) reader.send(signal);
    },
    disposal() {
      const withdrawals = members
        .identities()
        .map(({ id }) => Object.freeze({ target: id }));
      return (revision: number) => {
        for (const reader of readers) {
          reader.send({
            revision,
            cause: { kind: "dispose" },
            assignments: [],
            evaluated: [],
            withdrawals: Object.freeze(withdrawals),
          });
          reader.stop();
        }
      };
    },
  };
}
