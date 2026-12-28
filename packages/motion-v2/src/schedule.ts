import type { Use } from "./requirements.js";
import { attempt } from "./provision.js";
import type { Identity, Lifetime, Reference } from "./access.js";
import type { Step, Tick } from "./description.js";

import type { Scalar } from "./values.js";
export interface Appointment<W extends symbol> {
  readonly tick: number;
  readonly cause: string;
  readonly owner: Lifetime<W>;
}

export interface Scheduled<W extends symbol> {
  readonly owner: Identity<W>;
  readonly tick: Tick;
  readonly cause: string;
  readonly kind: Due<W>["kind"];
  readonly target?: Identity<W>;
}
type Due<W extends symbol> =
  | Request<W>
  | (Appointment<W> & { readonly kind: "wake" });
export function queued<W extends symbol>(request: Due<W>) {
  return request.kind === "release" || request.kind === "input";
}

export type Request<W extends symbol> = Appointment<W> &
  (
    | { readonly kind: "event"; readonly payload: Scalar }
    | {
        readonly kind: "release";
        readonly target: Lifetime<W>;
      }
    | (Use<W> & {
        readonly kind: "source" | "input";
        readonly apply: (commands: {
          update<T>(
            source: Lifetime<W>,
            target: Reference<W, T>,
            operation: (value: T) => T,
          ): void;
        }) => void;
      })
  );
// A pending action must not retain the provisional registry or other
// declarations submitted alongside it. The destination is also its use.
export function source<W extends symbol, T>(
  when: Appointment<W>,
  kind: "input" | "source",
  reading: Reference<W, T>,
  operation: (v: T) => T,
) {
  return {
    ...when,
    kind,
    reading,
    role: "target",
    exclusive: false,
    apply({ update }) {
      update(when.owner, reading, (value) =>
        attempt(when.owner, () => operation(value)),
      );
    },
  } satisfies Request<W>;
}

export interface Timing<W extends symbol> {
  readonly step: Step;
  readonly tick: () => Tick;
  readonly pending: ReturnType<typeof schedule<W>>;
}

export function checkDeadline(tick: number, now: number) {
  if (!Number.isSafeInteger(tick) || tick <= now)
    throw RangeError("expected a future simulation tick");
}

// A live request owns its position in a minimum heap. Cancelling even the
// last request for a far-away tick releases the action immediately.
export function schedule<W extends symbol>() {
  interface Entry {
    request: Due<W>;
    order: number;
    index: number;
  }
  const entries: Entry[] = [];
  let order = 0;
  function before(a: Entry, b: Entry) {
    if (a.request.tick !== b.request.tick)
      return a.request.tick < b.request.tick;
    const first = queued(a.request),
      second = queued(b.request);
    return first === second ? a.order < b.order : first;
  }
  function move(entry: Entry, here: number) {
    entries[here] = entry;
    entry.index = here;
  }
  function place(entry: Entry, here: number) {
    while (here > 0) {
      const parent = entries[Math.floor((here - 1) / 2)];
      if (!parent || !before(entry, parent)) break;
      const index = parent.index;
      move(parent, here);
      here = index;
    }
    for (;;) {
      const left = entries[here * 2 + 1],
        right = entries[here * 2 + 2];
      if (!left) break;
      const child = right && before(right, left) ? right : left;
      if (!before(child, entry)) break;
      const index = child.index;
      move(child, here);
      here = index;
    }
    move(entry, here);
  }
  return {
    inspect(): readonly Scheduled<W>[] {
      return entries
        .slice()
        .sort((a, b) => (before(a, b) ? -1 : before(b, a) ? 1 : 0))
        .map(({ request }) => ({
          owner: request.owner,
          tick: { unit: "simulation tick", value: request.tick },
          cause: request.cause,
          kind: request.kind,
          target:
            request.kind === "release"
              ? request.target
              : "reading" in request
                ? request.reading
                : undefined,
        }));
    },
    get next() {
      return entries[0]?.request;
    },
    clear() {
      entries.length = 0;
    },
    add(request: Due<W>, release?: () => undefined) {
      const entry = { request, index: entries.length, order: order++ };
      place(entry, entry.index);
      return (): undefined => {
        if (entry.index < 0) return;
        const last = entries.pop();
        if (last && last !== entry) place(last, entry.index);
        entry.index = -1;
        release?.();
      };
    },
  };
}
