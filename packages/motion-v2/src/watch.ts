import {
  Local,
  type Reading,
  type Read,
  type Lifetime,
  type registry,
} from "./access.js";
import { differs, resolveInput, type InputAt } from "./input.js";
import type { Outcome } from "./outcome.js";
import { Refusal } from "./provision.js";

export interface Subscription {
  readonly failure: { readonly error: unknown } | undefined;
  unsubscribe(): void;
}
export type AcceptedInputs<W extends symbol, T extends readonly unknown[]> = {
  readonly [K in keyof T]: InputAt<W, T[K], "accepted">;
};
export interface Sample<T> {
  readonly revision: number;
  readonly result: T;
}
export interface Watch<W extends symbol, Stamp extends object> {
  <const T extends readonly [unknown, ...unknown[]], R>(
    inputs: AcceptedInputs<W, T>,
    measure: (...values: T) => R,
    notify: (sample: Sample<R> & Stamp) => void,
  ): Outcome<Subscription>;
}

// Retaining a failure report must not retain the observer or the world.
export function subscription(unlink: (() => void) | undefined) {
  let failure: Subscription["failure"];
  const handle: Subscription = {
    get failure() {
      return failure;
    },
    unsubscribe() {
      const remove = unlink;
      unlink = undefined;
      remove?.();
    },
  };
  return {
    handle,
    check() {
      if (!unlink) throw Error("subscription ended");
    },
    fail(error: unknown) {
      if (!unlink) return;
      failure = { error: error instanceof Refusal ? error.error : error };
      handle.unsubscribe();
    },
  };
}

// A public observer selects live accepted readings and never acquires
// the lifetime or withdrawal authority of a simulation participant.
export function selectReadings<W extends symbol>(
  inputs: ReadonlyArray<InputAt<W, unknown, "accepted">>,
  members: ReturnType<typeof registry<W>>,
  revision: number,
) {
  const selected = [];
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
        revision,
      } as const;
    selected.push({ ...use, index });
  }
  return { accepted: true, result: selected, revision } as const;
}
export function watches<W extends symbol>(
  members: ReturnType<typeof registry<W>>,
) {
  interface Listener {
    check: () => void;
    send: () => void;
    stop: () => void;
    fail: (error: unknown) => void;
  }
  interface Interest {
    owner: Listener;
    reading: Reading<W, unknown>;
    select: (whole: unknown) => unknown;
    same: (a: unknown, b: unknown) => boolean;
  }
  const watchers = new Map<object, Set<Interest>>();
  function register<Stamp extends object>(
    revision: () => number,
    stamp: () => Stamp,
  ): Watch<W, Stamp> {
    return function watch<const T extends readonly [unknown, ...unknown[]], R>(
      inputs: AcceptedInputs<W, T>,
      measure: (...values: T) => R,
      notify: (sample: Sample<R> & Stamp) => void,
    ) {
      const uses: Interest[] = [];
      const { handle, check, fail } = subscription(() => {
        for (const use of uses) {
          const group = watchers.get(use.reading);
          if (group?.delete(use) && group.size === 0)
            watchers.delete(use.reading);
        }
      });
      const owner: Listener = {
        stop: handle.unsubscribe,
        check,
        fail,
        send() {
          try {
            const values = uses.map((use) => {
              check();
              const value = members.sample(use)();
              check();
              return use.select(value);
            });
            check();
            const result = measure(...(values as unknown as T));
            check();
            notify({ ...stamp(), revision: revision(), result });
          } catch (error) {
            fail(error);
          }
        },
      };
      const at = revision();
      const interests = selectReadings(inputs, members, at);
      if (!interests.accepted) return interests;
      if (!interests.result.length)
        return {
          accepted: false,
          cause: "missing role",
          role: 0,
          target: inputs,
          revision: at,
        } as const;
      for (const use of interests.result) uses.push({ ...use, owner });
      for (const use of uses) {
        let group = watchers.get(use.reading);
        if (!group) watchers.set(use.reading, (group = new Set()));
        group.add(use);
      }
      owner.send();
      return { accepted: true, result: handle, revision: at } as const;
    };
  }
  return {
    register,
    prepare(
      changes: ReadonlyMap<Reading<W, unknown>, Read<unknown>>,
      retiring: ReadonlySet<Lifetime<W>>,
    ) {
      if (!watchers.size) return;
      for (const target of retiring) {
        const uses = watchers.get(target);
        if (uses) for (const use of uses) use.owner.stop();
      }
      let due: Set<Listener> | undefined;
      for (const [reading, proposed] of changes) {
        const uses = watchers.get(reading);
        if (!uses) continue;
        for (const use of uses) {
          if (due?.has(use.owner)) continue;
          try {
            if (
              differs(
                use,
                () => members.sample(use)(),
                () => proposed.read(),
                use.owner.check,
              )
            )
              (due ??= new Set()).add(use.owner);
          } catch (error) {
            use.owner.fail(error);
          }
        }
      }
      if (due)
        return () => {
          for (const owner of due) owner.send();
        };
      return;
    },
    dispose() {
      for (const group of watchers.values())
        for (const use of group) use.owner.stop();
    },
  };
}
