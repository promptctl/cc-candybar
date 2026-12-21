import {
  source,
  type Control,
  type Dispose,
  type Events,
  type Input,
} from "./inputs.js";
import type { Point } from "./geometry.js";
import type { Mount } from "./constraints.js";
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

export function follow(part: Control, { frequency = 2.1 } = {}) {
  if (!Number.isFinite(frequency) || frequency <= 0)
    throw new RangeError("Expected a positive spring frequency in Hz");
  return on(part, (site) => site.follow(frequency));
}

function resistance(value: number) {
  if (!Number.isFinite(value) || value < 0)
    throw new RangeError("Expected non-negative resistance");
  return value;
}
function position({ x, y }: Point) {
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw new RangeError("Expected a finite point in metres");
  return { x, y };
}

export function rail(
  part: Control,
  guide: { axis: "x" | "y"; resistance?: number },
) {
  const constraint = {
    kind: "rail" as const,
    axis: guide.axis,
    resistance: resistance(guide.resistance ?? 0),
  };
  return support(part, constraint);
}

// [LAW:no-ambient-temporal-coupling] Store the prior offset until the
// view has integrated elapsed time. Reading a live target in the step
// would let the latest change alter the preceding interval.
function support(
  part: Control,
  ground: Mount,
  offset: Input<Point> = { x: 0, y: 0 },
) {
  const target = source(offset);
  return on(part, (site, change) => {
    let at = position(target.get());
    const cancel = site.joints.support(site, ground, () => at);
    const stop = target.subscribe(() =>
      change(() => {
        at = position(target.get());
      }),
    );
    return () => {
      stop();
      cancel();
    };
  });
}

export function pin(part: Control, options: { offset?: Input<Point> } = {}) {
  return support(part, { kind: "pin" }, options.offset);
}

export function pivot(
  part: Control,
  options: { anchor?: Point; offset?: Input<Point>; resistance?: number } = {},
) {
  return support(
    part,
    {
      kind: "pivot",
      anchor: position(options.anchor ?? { x: 0, y: 0 }),
      resistance: resistance(options.resistance ?? 0),
    },
    options.offset,
  );
}

export function link(a: Control, b: Control): Behavior {
  if (a === b) throw Error("A link needs two distinct placements");
  return {
    controls: [a, b],
    [bind](sites) {
      return sites[0]!.joints.link(sites[0]!, sites[1]!);
    },
  };
}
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
