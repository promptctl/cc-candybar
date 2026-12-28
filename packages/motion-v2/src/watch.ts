import {
  Local,
  type Reading,
  type Read,
  type Lifetime,
  type registry,
} from "./access.js";
import { differs, selection, type InputAt } from "./input.js";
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

export function watches<W extends symbol>(
  members: ReturnType<typeof registry<W>>,
) {
  interface Listener {
    active: boolean;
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
      let failure: Subscription["failure"];
      const owner: Listener = {
        active: true,
        send() {
          if (!owner.active) return;
          try {
            const values = uses.map((use) => use.select(members.sample(use)()));
            const result = measure(...(values as unknown as T));
            notify({ ...stamp(), revision: revision(), result });
          } catch (error) {
            owner.fail(error);
          }
        },
        stop() {
          owner.active = false;
          for (const use of uses) {
            const group = watchers.get(use.reading);
            if (group?.delete(use) && group.size === 0)
              watchers.delete(use.reading);
          }
          uses.length = 0;
        },
        fail(error) {
          failure = { error: error instanceof Refusal ? error.error : error };
          owner.stop();
        },
      };
      const at = revision();
      const count = inputs.length;
      if (!count)
        return {
          accepted: false,
          cause: "missing role",
          role: 0,
          target: inputs,
          revision: at,
        } as const;
      for (let i = 0; i < count; i++) {
        const input = inputs[i],
          selected = input?.[selection];
        if (
          !selected ||
          input?.when !== "accepted" ||
          selected.source instanceof Local ||
          !members.value(selected.source)
        )
          return {
            accepted: false,
            cause: "inactive endpoint",
            role: i,
            target: selected?.source ?? inputs,
            revision: at,
          } as const;
        uses.push({
          reading: selected.source,
          select: selected.select,
          same: selected.same,
          owner,
        });
      }
      for (const use of uses) {
        let group = watchers.get(use.reading);
        if (!group) watchers.set(use.reading, (group = new Set()));
        group.add(use);
      }
      owner.send();
      const result: Subscription = {
        unsubscribe: owner.stop,
        get failure() {
          return failure;
        },
      };
      return { accepted: true, result, revision: at } as const;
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
