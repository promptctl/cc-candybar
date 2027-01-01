import type { Use } from "./requirements.js";
import { attempt, Unsupported } from "./provision.js";
import type { Identity, Lifetime, Reference } from "./access.js";
import type { Step, Tick } from "./description.js";

import type { Scalar } from "./values.js";
export interface Appointment<W extends symbol> {
  readonly tick: number;
  readonly cause: string;
  readonly owner: Lifetime<W>;
}
type Wake = { readonly kind: "wake" } | { readonly kind: "end wake" };

export type Scheduled<W extends symbol> = {
  readonly owner: Identity<W>;
  readonly tick: Tick;
  readonly cause: string;
} & (
  | {
      readonly kind: "source" | "input" | "release";
      readonly target: Identity<W>;
    }
  | { readonly kind: "event"; readonly payload: Scalar }
  | Wake
);
type Due<W extends symbol> = Request<W> | (Appointment<W> & Wake);
export function queued<W extends symbol>(request: Due<W>) {
  return request.kind === "release" || request.kind === "input";
}
// An end wake participates in the interval that ends at its advertised tick.
export function activation<W extends symbol>(request: Due<W>) {
  return request.tick - Number(request.kind === "end wake");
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

function describe<W extends symbol>(request: Due<W>): Scheduled<W> {
  const { owner, cause, kind } = request;
  const tick: Tick = { unit: "simulation tick", value: request.tick };
  if (kind === "event")
    return { owner, cause, tick, kind, payload: request.payload };
  if (kind === "wake" || kind === "end wake")
    return { owner, cause, tick, kind };
  return {
    owner,
    cause,
    tick,
    kind,
    target: kind === "release" ? request.target : request.reading,
  };
}
type Key = Identity<symbol>;
export type SavedSchedule = ReadonlyMap<
  Key,
  { position: number; request: Scheduled<symbol> }
>;

export function checkRequests<W extends symbol>(
  schedule: SavedSchedule,
  requests: ReadonlyArray<Request<W>>,
  before: (id: Key) => Key,
  wake: (id: Key, request: Scheduled<symbol>, position: number) => void,
) {
  const pending = new Map(
    requests.map((request) => [before(request.owner), describe(request)]),
  );
  for (const [key, { position, request: saved }] of schedule) {
    if (saved.kind === "wake" || saved.kind === "end wake") {
      wake(key, saved, position);
      continue;
    }
    const actual = pending.get(key);
    if (
      !actual ||
      saved.kind !== actual.kind ||
      actual.tick.value !== saved.tick.value ||
      actual.cause !== saved.cause ||
      ("target" in saved &&
        (!("target" in actual) || before(actual.target) !== saved.target)) ||
      (saved.kind === "event" &&
        (actual.kind !== "event" || !Object.is(saved.payload, actual.payload)))
    )
      throw new Unsupported(key, "changed appointment");
    pending.delete(key);
  }
  const extra = pending.keys().next().value;
  if (extra) throw new Unsupported(extra, "unexpected appointment");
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
  function compare(a: Entry, b: Entry) {
    function priority(request: Due<W>) {
      return queued(request) ? 0 : request.kind === "end wake" ? 2 : 1;
    }
    return (
      activation(a.request) - activation(b.request) ||
      priority(a.request) - priority(b.request) ||
      a.order - b.order
    );
  }
  function move(entry: Entry, here: number) {
    entries[here] = entry;
    entry.index = here;
  }
  function place(entry: Entry, here: number) {
    while (here > 0) {
      const parent = entries[Math.floor((here - 1) / 2)];
      if (!parent || compare(entry, parent) >= 0) break;
      const index = parent.index;
      move(parent, here);
      here = index;
    }
    for (;;) {
      const left = entries[here * 2 + 1],
        right = entries[here * 2 + 2];
      if (!left) break;
      const child = right && compare(right, left) < 0 ? right : left;
      if (compare(child, entry) >= 0) break;
      const index = child.index;
      move(child, here);
      here = index;
    }
    move(entry, here);
  }
  return {
    inspect(): ReadonlyArray<Scheduled<W>> {
      return entries
        .slice()
        .sort(compare)
        .map(({ request }) => describe(request));
    },
    get next() {
      return entries[0]?.request;
    },
    clear() {
      entries.length = 0;
    },
    add(request: Due<W>, release?: () => undefined, position = order) {
      order = Math.max(order, position + 1);
      const entry = { request, index: entries.length, order: position };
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
