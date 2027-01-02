import type { Step } from "./description.js";
import { checkBirth, limitValue, type GrainSource } from "./grain-source.js";
import type { GrainId } from "./grains.js";

interface Life {
  readonly source: GrainSource;
  readonly born: number;
  readonly due?: number;
}
/** Counts since this producer was bound. Missed requests never become debt. */
export interface GrainReceipt {
  readonly live: number;
  readonly served: bigint;
  readonly unserved: bigint;
}
const emptyReceipt: GrainReceipt = Object.freeze({
  live: 0,
  served: 0n,
  unserved: 0n,
});
interface Producer {
  readonly limit: number;
  readonly receipt: GrainReceipt;
}
type Ledger = WeakMap<GrainSource, Producer>;
function producer(ledger: Ledger, source: GrainSource): Producer {
  const initial = source.initialLimit;
  if (initial === undefined) throw RangeError("expected a limited producer");
  return ledger.get(source) ?? { limit: initial, receipt: emptyReceipt };
}
// Capture only the ledger. A saved frame must not retain the flight or world.
export function receiptReader(ledger: Ledger) {
  return (source: GrainSource) => producer(ledger, source).receipt;
}
// All lives born from this source at this boundary share the same deadline.
export function lifeAt(source: GrainSource, tick: number, step: Step): Life {
  return { source, born: tick, due: checkBirth(source, tick, step) };
}
interface Lives<P extends symbol> {
  readonly lives: ReadonlyMap<GrainId<P>, Life>;
  readonly due: ReadonlyMap<number, ReadonlySet<GrainId<P>>>;
  readonly ticks: readonly number[];
  readonly ledger: Ledger;
  readonly updates?: Map<GrainSource, Producer>;
}
export function emptyLives<P extends symbol>(): Lives<P> {
  return { lives: new Map(), due: new Map(), ticks: [], ledger: new WeakMap() };
}
// Only publication changes the ledger. Staging touches the producers used
// by this edit, regardless of how many old producers have been abandoned.
export function commitLives<P extends symbol>(lives: Lives<P>) {
  if (!lives.updates) return;
  for (const [source, value] of lives.updates) lives.ledger.set(source, value);
  lives.updates.clear();
}
function insertion(ticks: readonly number[], value: number) {
  let lo = 0,
    hi = ticks.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (ticks[mid]! < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// [LAW:one-source-of-truth] An issued ID owns its deadline. The tick index
// only locates due IDs; retiring a life removes it from both views together.
export function editLives<P extends symbol>(prior: Lives<P>) {
  let lives: Map<GrainId<P>, Life> | undefined;
  let due: Map<number, ReadonlySet<GrainId<P>>> | undefined;
  let ticks: number[] | undefined;
  let updates: Map<GrainSource, Producer> | undefined;
  function status(source: GrainSource) {
    return (
      updates?.get(source) ??
      prior.updates?.get(source) ??
      producer(prior.ledger, source)
    );
  }
  function update(source: GrainSource, value: Producer) {
    (updates ??= new Map(prior.updates)).set(source, value);
  }
  const buckets = new Set<number>();
  function writableLives() {
    return (lives ??= new Map(prior.lives));
  }
  function writableTicks() {
    return (ticks ??= [...prior.ticks]);
  }
  function bucket(tick: number) {
    const index = (due ??= new Map(prior.due));
    if (!buckets.has(tick)) {
      index.set(tick, new Set(index.get(tick)));
      buckets.add(tick);
    }
    return index.get(tick) as Set<GrainId<P>>;
  }
  return {
    // [LAW:single-enforcer] Admit against the surviving lives at this end.
    // Store only the fractional stream phase elsewhere; missed whole requests
    // are reported here and never scheduled again.
    capacity(source: GrainSource, count: number) {
      if (source.initialLimit === undefined) return count;
      const current = status(source);
      return Math.min(count, Math.max(0, current.limit - current.receipt.live));
    },
    accept(source: GrainSource, count: number, served: number) {
      if (source.initialLimit === undefined) return;
      const current = status(source);
      const priorReceipt = current.receipt;
      const next = Object.freeze({
        live: priorReceipt.live + served,
        served: priorReceipt.served + BigInt(served),
        unserved: priorReceipt.unserved + BigInt(count - served),
      });
      update(source, { limit: current.limit, receipt: next });
    },
    setLimit(source: GrainSource, limit: number) {
      const current = status(source);
      update(source, { ...current, limit: limitValue(limit) });
    },
    born(id: GrainId<P>, life: Life) {
      const end = life.due;
      // Manual, unlimited grains need neither a deadline nor a receipt.
      // Their identity and position already belong to the population.
      if (end === undefined && life.source.initialLimit === undefined) return;
      writableLives().set(id, life);
      if (end !== undefined) {
        const members = bucket(end);
        if (!members.size) {
          const ordered = writableTicks();
          ordered.splice(insertion(ordered, end), 0, end);
        }
        members.add(id);
      }
    },
    retire(id: GrainId<P>) {
      const life = (lives ?? prior.lives).get(id);
      if (!life) return;
      writableLives().delete(id);
      if (life.source.initialLimit !== undefined) {
        const current = status(life.source);
        update(life.source, {
          ...current,
          receipt: Object.freeze({
            ...current.receipt,
            live: current.receipt.live - 1,
          }),
        });
      }
      if (life.due !== undefined) {
        const members = bucket(life.due);
        members.delete(id);
        if (!members.size) {
          due!.delete(life.due);
          buckets.delete(life.due);
          const ordered = writableTicks();
          ordered.splice(insertion(ordered, life.due), 1);
        }
      }
    },
    expiring(tick: number): ReadonlyArray<GrainId<P>> {
      const first = (ticks ?? prior.ticks)[0];
      return first !== undefined && first <= tick
        ? [...(due ?? prior.due).get(first)!]
        : [];
    },
    finish(): Lives<P> {
      return lives || updates
        ? {
            lives: lives ?? prior.lives,
            due: due ?? prior.due,
            ticks: ticks ?? prior.ticks,
            ledger: prior.ledger,
            updates,
          }
        : prior;
    },
  };
}
