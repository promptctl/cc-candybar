import type { Use } from "./requirements.js";
import { attempt } from "./provision.js";
import type { Lifetime, Reference } from "./access.js";
import type { Step, Tick } from "./description.js";

export interface Request<W extends symbol> {
  readonly tick: number;
  readonly cause: string;
  readonly owner: Lifetime<W>;
  readonly apply: (commands: {
    update<T>(target: Reference<W, T>, operation: (value: T) => T): void;
  }) => void;
}
// A pending action must not retain the provisional registry or other
// declarations submitted alongside it. The destination is also its use.
export function source<W extends symbol, T>(
  owner: Lifetime<W>,
  tick: number,
  cause: string,
  reading: Reference<W, T>,
  operation: (v: T) => T,
) {
  return {
    owner,
    tick,
    cause,
    reading,
    role: "target",
    exclusive: false,
    apply({ update }) {
      update(reading, (value) => attempt(owner, () => operation(value)));
    },
  } satisfies Request<W> & Use<W>;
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
    request: Request<W>;
    order: number;
    index: number;
  }
  const entries: Entry[] = [];
  let order = 0;
  function before(a: Entry, b: Entry) {
    return a.request.tick === b.request.tick
      ? a.order < b.order
      : a.request.tick < b.request.tick;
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
    get next() {
      return entries[0]?.request;
    },
    add(request: Request<W>, release: () => undefined) {
      const entry = { request, index: entries.length, order: order++ };
      place(entry, entry.index);
      return (): undefined => {
        if (entry.index < 0) return;
        const last = entries.pop();
        if (last && last !== entry) place(last, entry.index);
        entry.index = -1;
        release();
      };
    },
  };
}
