import type { Step } from "./description.js";
import { checkBirth, type GrainSource } from "./grain-source.js";
import type { GrainId } from "./grains.js";

interface Life {
  readonly source: GrainSource;
  readonly born: number;
  readonly due?: number;
}
// All lives born from this source at this boundary share the same deadline.
export function lifeAt(source: GrainSource, tick: number, step: Step): Life {
  return { source, born: tick, due: checkBirth(source, tick, step) };
}
interface Lives<P extends symbol> {
  readonly lives: ReadonlyMap<GrainId<P>, Life>;
  readonly due: ReadonlyMap<number, ReadonlySet<GrainId<P>>>;
  readonly ticks: readonly number[];
}
export function emptyLives<P extends symbol>(): Lives<P> {
  return { lives: new Map(), due: new Map(), ticks: [] };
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
    born(id: GrainId<P>, life: Life) {
      const end = life.due;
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
      return lives
        ? { lives, due: due ?? prior.due, ticks: ticks ?? prior.ticks }
        : prior;
    },
  };
}
