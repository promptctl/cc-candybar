import type { Control, Dispose, Events } from "./inputs.js";
import type { Point } from "./geometry.js";
import type { Part } from "./rigid.js";

// [LAW:locality-or-seam] Behavior construction names placements. Only the
// mount can resolve a recipe to live bodies and its own dated inputs.
export const bind = Symbol("bind");
type Change = (apply: () => void) => void;
export interface Behavior {
  readonly controls: readonly Control[];
  [bind](sites: readonly Part[], change: Change): Dispose;
}

function on(
  part: Control,
  install: (site: Part, change: Change) => Dispose,
): Behavior {
  return {
    controls: [part],
    [bind]: (sites, change) => install(sites[0]!, change),
  };
}

export const follow = (part: Control) => on(part, (site) => site.follow());
export const solid = (part: Control) => on(part, (site) => site.solid());
export const draggable = (part: Control) =>
  on(part, (site) => {
    site.draggable++;
    return () => {
      site.draggable--;
    };
  });

export type Impulse = Point;
export const impulse = (
  part: Control,
  pushes: Pick<Events<Impulse>, "subscribe">,
) =>
  on(part, (site, change) =>
    pushes.subscribe(({ x, y }) => {
      if (!Number.isFinite(x) || !Number.isFinite(y))
        throw new RangeError("Expected a finite impulse in N·s");
      change(() => site.body.applyImpulse({ x, y }, true));
    }),
  );
