import type { JointWork } from "./contribution.js";
import type { GrainId } from "./grains.js";

export const springFrame = Symbol.for("@promptctl/candymotion/spring-frame");
const networkKey = Symbol.for("@promptctl/candymotion/spring-network");

// The frame supplies local neighbors; each linked route supplies its own
// neighbors. Neither needs to know which other owners share the interval.
export interface SpringFrame {
  readonly full: boolean;
  readonly activity?: ReadonlySet<GrainId>;
  readonly neighbors: (frame: object, id: GrainId) => readonly GrainId[];
}
export interface SpringEnd {
  readonly frame: object;
  readonly info?: SpringFrame;
  readonly dirty: ReadonlySet<GrainId>;
  readonly selected: Set<GrainId>;
  readonly near: (id: GrainId, take: (other: GrainId) => void) => void;
}
interface Route {
  readonly first: SpringEnd;
  readonly second: SpringEnd;
}

function network(work: JointWork) {
  const routes: Route[] = [];
  const frames = new Map<object, SpringEnd[]>();
  const opposite = new Map<SpringEnd, SpringEnd>();
  const matching = new WeakMap<ReadonlySet<symbol>, boolean>();
  let full = work.full;
  function same(previous: ReadonlySet<symbol>) {
    let equal = matching.get(previous);
    if (equal === undefined) {
      equal =
        previous.size === work.members.size &&
        [...previous].every((member) => work.members.has(member));
      matching.set(previous, equal);
    }
    return equal;
  }
  return {
    get full() {
      return full;
    },
    requireFull() {
      full = true;
    },
    add(route: Route, previous?: ReadonlySet<symbol>) {
      const changed = !previous || !same(previous);
      if (changed) full = true;
      routes.push(route);
      opposite.set(route.first, route.second);
      opposite.set(route.second, route.first);
      for (const end of [route.first, route.second]) {
        const ends = frames.get(end.frame);
        if (ends) ends.push(end);
        else frames.set(end.frame, [end]);
        if (end.info?.full) full = true;
      }
      return changed;
    },
    finish() {
      // A route keeps its selected identities, never the other routes or their
      // frames. In particular, withdrawing a link must release its old flight.
      function release() {
        routes.length = 0;
        frames.clear();
        opposite.clear();
      }
      if (full) {
        release();
        return;
      }
      const queue: Array<{ frame: object; id: GrainId }> = [];
      const seen = new Set<GrainId>();
      function visit(frame: object, id: GrainId) {
        if (seen.has(id)) return;
        seen.add(id);
        queue.push({ frame, id });
      }
      for (const { first, second } of routes)
        for (const end of [first, second]) {
          for (const id of end.dirty) visit(end.frame, id);
          for (const id of end.info?.activity ?? []) visit(end.frame, id);
        }
      for (let i = 0; i < queue.length; i++) {
        const { frame, id } = queue[i]!;
        const ends = frames.get(frame) ?? [];
        for (const other of ends[0]?.info?.neighbors(frame, id) ?? [])
          visit(frame, other);
        for (const end of ends) {
          end.selected.add(id);
          // The opposite endpoint belongs to the same registered route.
          const route = opposite.get(end)!;
          end.near(id, (other) => visit(route.frame, other));
        }
      }
      release();
    },
  };
}

export function springNetwork(work: JointWork) {
  let group = work.groups.get(networkKey) as
    | ReturnType<typeof network>
    | undefined;
  if (!group) {
    group = network(work);
    work.groups.set(networkKey, group);
  }
  return group;
}
