import {
  cone,
  directionalSource,
  mountedSource,
  unitBearing,
  type Bearing,
  type DirectionalSource,
} from "@promptctl/candymotion";

const arm = Symbol("arm");
const support = Symbol("support");
const local = { local: arm } as const;
const tip = directionalSource({ frame: local, x: 1, y: 0 }, [1, 0]);
const upward = directionalSource({ frame: local, x: 1, y: 0 }, [0, 1]);
const foreign = directionalSource(
  { frame: { local: support } as const, x: 1, y: 0 },
  [1, 0],
);

function close(actual: number, expected: number) {
  if (!(Math.abs(actual - expected) < 1e-12))
    throw Error(`Expected ${expected}, received ${actual}`);
}
function refuses(run: () => unknown) {
  try {
    run();
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
  throw Error("expected refusal");
}

for (const [dx, dy] of [
  [0, 0],
  [17, -29],
] as const) {
  const point = (x: number, y: number) => ({
    frame: "world" as const,
    x: x + dx,
    y: y + dy,
  });
  function pose(angle: number) {
    return {
      id: arm as typeof arm,
      x: 2 + dx,
      y: 1 + dy,
      angle,
      get vx(): never {
        throw Error("irrelevant velocity");
      },
      get colour(): never {
        throw Error("irrelevant paint");
      },
    };
  }
  const probes = [point(4, 1), point(5, 1), point(2, 3), point(2, 4)];
  for (const [angle, x, y, u, v, mask, inside] of [
    [0, 3, 1, 1, 0, "1100", point(4, 1.25)],
    [Math.PI / 2, 2, 2, 0, 1, "0011", point(1.75, 3)],
    [0, 3, 1, 1, 0, "1100", point(4, 1.25)],
  ] as const) {
    const source = mountedSource(pose(angle), tip);
    const contains = cone(source, 0.9);
    close(source.at.x, x + dx);
    close(source.at.y, y + dy);
    close(source.forward[0], u);
    close(source.forward[1], v);
    if (probes.map((p) => +contains(p)).join("") !== mask || !contains(inside))
      throw Error("incorrect cone at mounted tip");
    if (!angle && contains(point(4, 1.75))) throw Error("cone starts at pivot");
    // The fan at this off-axis point blows parallel to the declared bearing.
    const fan = (probe: typeof inside): Bearing | undefined =>
      contains(probe) ? unitBearing(source.forward) : undefined;
    const direction = fan(inside);
    if (!direction) throw Error("missing off-axis fan sample");
    close(direction[0], u);
    close(direction[1], v);
  }

  // Changing only the authored bearing leaves the tip fixed.
  const up = mountedSource(pose(0), upward);
  const left = mountedSource(pose(Math.PI / 2), upward);
  if (!cone(up, 0.9)(point(3, 2)) || cone(up, 0.9)(point(4, 1)))
    throw Error("bearing was taken from the tip offset");
  if (!cone(left, 0.9)(point(1, 2))) throw Error("bearing failed to turn");
  close(up.at.x, 3 + dx);
  close(up.at.y, 1 + dy);

  const fixed = directionalSource(point(3, 1), [2, 0]);
  if (probes.map((p) => +cone(fixed, 0.9)(p)).join("") !== "1100")
    throw Error("fixed source needed a mount");
  if (cone(fixed, 1)(point(4, 1)) || cone(fixed, 0.9)(fixed.at))
    throw Error("cone must be strict and sample along a defined direction");
  const diagonal = directionalSource(point(0, 0), [1, 6]);
  if (cone(diagonal, 1)(point(1, 6)) || !cone(diagonal, 0.9)(point(1, 6)))
    throw Error("roundoff admitted a cosine greater than one");
  if (cone(diagonal, -1)(point(-1, -6)))
    throw Error("roundoff put an antiparallel ray inside");
  refuses(() => {
    // @ts-expect-error The support's local point cannot mount on the arm.
    mountedSource(pose(0), foreign);
  });
  refuses(() => {
    // @ts-expect-error A physical query needs a world point.
    cone(fixed, 0.9)(tip.at);
  });
  refuses(() => directionalSource(point(3, 1), [0, 0]));
  refuses(() => directionalSource(point(3, 1), [NaN, 1]));

  const writable = { local: arm as symbol };
  const retained = directionalSource({ frame: writable, x: 1, y: 0 }, [1, 0]);
  writable.local = support;
  refuses(() =>
    mountedSource(
      { id: support as symbol, x: 2 + dx, y: 1 + dy, angle: 0 },
      retained,
    ),
  );
  close(
    mountedSource(
      { id: arm as symbol, x: 2 + dx, y: 1 + dy, angle: 0 },
      retained,
    ).at.x,
    3 + dx,
  );
}

const far = mountedSource(
  { id: arm, x: 2 ** 54, y: 1, angle: 0 },
  directionalSource(tip.at, [Number.MIN_VALUE, 0]),
);
if (far.at.x !== 2 ** 54 || unitBearing(far.forward)[0] !== 1)
  throw Error("world position erased the relative bearing");

const wide = directionalSource({ frame: local, x: 0, y: 0 }, [
  Number.MAX_VALUE,
  Number.MIN_VALUE,
]);
const still = mountedSource({ id: arm, x: 0, y: 0, angle: 0 }, wide);
if (!cone(still, -1)({ frame: "world", x: -1, y: 0 }))
  throw Error("identity rotation lost a component of the bearing");
const direction = [Number.MAX_VALUE, Number.MAX_VALUE] as const;
let reads = 0;
Object.defineProperty(direction, 0, {
  get() {
    if (++reads !== 1) throw Error("borrowed bearing read twice");
    return Number.MAX_VALUE;
  },
});
let angles = 0;
const large = mountedSource(
  {
    id: arm,
    x: 0,
    y: 0,
    get angle() {
      if (++angles !== 1) throw Error("borrowed angle read twice");
      return Math.PI / 4;
    },
  },
  { at: wide.at, forward: direction },
);
if (!cone(large, 0.9)({ frame: "world", x: 0, y: 1 }))
  throw Error("a finite direction was lost during rotation");

const boundary = cone(
  directionalSource({ frame: "world", x: 0, y: 0 }, [1, 0]),
  0.9,
);
if (
  !boundary({ frame: "world", x: 1, y: 0.48432210483785254 }) ||
  boundary({ frame: "world", x: 1, y: 0.4843221048378526 })
) {
  throw Error("misclassified the probe at the representable cone boundary");
}

const suppliedPose = { id: arm, x: 10, y: 20, angle: Math.PI / 2 };
refuses(() =>
  mountedSource(suppliedPose, {
    // @ts-expect-error A raw local coordinate must be a number before rotation.
    at: { frame: local, x: "1", y: 0 },
    forward: [1, 0],
  }),
);
refuses(() =>
  // @ts-expect-error A structural pose must have numeric world coordinates.
  mountedSource({ ...suppliedPose, y: true }, tip),
);

function borrowed<F>(frame: F): DirectionalSource<F> {
  const slot = { frame, x: 0, y: 0 };
  return {
    get at() {
      slot.x = 1;
      return slot;
    },
    get forward() {
      slot.x = 3;
      return [1, 0] as const;
    },
  };
}
const selected = mountedSource(
  { id: arm, x: 0, y: 0, angle: 0 },
  borrowed(local),
);
if (
  selected.at.x !== 1 ||
  !cone(borrowed("world" as const), 0.9)({ frame: "world", x: 2, y: 0 })
)
  throw Error("bearing displaced the borrowed point");

const slot = { frame: "world" as const, x: 1, y: 0 };
const borrowedBearing = [1, 0] as const;
Object.defineProperty(borrowedBearing, 0, {
  get() {
    slot.x = 3;
    return 1;
  },
});
if (directionalSource(slot, borrowedBearing).at.x !== 1)
  throw Error("source construction reread the borrowed point");
