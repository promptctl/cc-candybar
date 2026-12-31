import {
  accepted,
  centroid,
  createTimedWorld,
  cut,
  mapCut,
  materialFrame,
  perspective,
  stripePhase,
  whole,
  type Point,
  type Quantity,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { at, front, mark, plate } from "./plate.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
const metre = (value: number): Quantity<"m"> => ({ unit: "m", value });
const px = (value: number): Quantity<"px"> => ({ unit: "px", value });
const world = (x: number, y = 0): Point<"world"> => ({ frame: "world", x, y });
const view = Symbol("view");
const pixel = (x: number, y: number): Point<typeof view> => ({
  frame: view,
  x,
  y,
});
const camera = (pan: number) =>
  perspective(view, [pan, 0, 0], {
    width: px(200),
    height: px(120),
    focalLength: px(8),
  });
const material = stripePhase(at(0, 0), metre(1));
const global = stripePhase(world(0), metre(1));
const screen = stripePhase(pixel(100, 60), px(8));
function readings(x: number, pan: number) {
  const p = camera(pan).project([x, 0, 1]);
  check(p, "visible mark");
  return [material(at(0, 0)), global(world(x)), screen(p)];
}
function phases(actual: number[], expected: number[]) {
  check(
    actual.every((v, i) => Math.abs(v - expected[i]!) < 1e-12),
    "phase",
  );
}
phases(readings(0, 0), [0, 0, 0]);
phases(readings(0.25, 0), [0, 0.25, 0.25]);
phases(readings(0.25, 0.25), [0, 0.25, 0]);
check(global(world(-0.25)) === 0.75, "negative wrap");
const shifted = stripePhase(world(0.25), metre(1));
check(shifted(world(2 ** 54)) === 0.75, "distant origin");
check(global(world(-Number.EPSILON / 8)) > 0.99, "near wrap");
const seam = stripePhase(world(-0.5), metre(1));
check(seam(world(0.5 - 2 ** -54)) > 0.99, "rounded seam");
check(
  stripePhase(pixel(0, 0), px(8))(pixel(-Number.MIN_VALUE, 0)) > 0.99,
  "underflow seam",
);
// A second independent tile shares the same world stripe.
check(global(world(1.25)) === global(world(0.25)), "tile continuity");

// Two tiles meet at a half-band. Identity placement cannot change the ink.
const tile = materialFrame(at(0, 0), 1);
const placed = (x: number) => tile.world(at(x, 0), { x: 0, y: 0, angle: 0 });
for (const origin of [world(0.8), placed(0.8)]) {
  const band = stripePhase(origin, metre(1));
  check(
    band(world(0.3)) < 0.5 && band(world(0.3)) === band(placed(0.3)),
    "plain and placed marks agree at a colour boundary",
  );
}

const stock = materialFrame(at(2 ** 56, 2 ** 56), 1);
const offset = (x: number) => stock.material(stock.local(x, 0));
const print = stripePhase(offset(0.25), metre(1));
check(offset(0).x === offset(3.5).x, "rounded material marks coincide");
check(print(offset(0)) === 0.75 && print(offset(3.5)) === 0.25, "print origin");
check(material(offset(0.5)) === 0.5, "plain origin and constructed mark");
check(print(at(0, 0)) === 0.75, "constructed origin and plain mark");
const distant = { x: 2 ** 56, y: 0, angle: 0 };
check(
  global(stock.world(offset(3.5), distant)) === 0.5,
  "survey at the placed mark",
);
check(
  print({ ...offset(0.5), x: 1 }) === 0.75,
  "edited x replaces its construction",
);
function borrowed(x: number): Point<"world"> {
  let read = false;
  return {
    frame: "world",
    get x() {
      if (read) throw Error("stripe reread x");
      read = true;
      return x;
    },
    get y(): never {
      throw Error("stripe read y");
    },
  };
}
check(
  stripePhase(borrowed(1.25), metre(1))(borrowed(0.5)) === 0.25,
  "one-axis survey",
);

// The projection separates these points by exactly one stripe at depth 3.
const p = camera(0).project([10, 0, 3])!;
const q = camera(0).project([13, 0, 3])!;
check(
  stripePhase(p, px(8))(q) === 0 && stripePhase(q, px(8))(p) === 0,
  "projected seam in either direction",
);

const parts = cut(plate, at(2, 0), at(2, 4));
const localFrame = Symbol("pieces");
const mapping = mapCut(front, localFrame, parts, (region) => {
  const centre = centroid(region);
  return { frame: localFrame, x: -centre.x, y: -centre.y };
});
const survivor = mapping.survivors(mark(3.5, 2));
check(survivor.kind === "unique", "survivor");
const source = mapping.sourceAt(survivor.value);
check(source && source !== "new surface", "source mark");
check(material(source.local) === 0.5, "retained source phase");
// Recentring a piece changes its local coordinates. Recover the source
// through the correspondence before evaluating the original stripe.
check(Math.abs(survivor.value.local.x - 1 / 3) < 1e-12, "recentered mark");
check(
  material(source.local) !== global(world(survivor.value.local.x)),
  "wrong frame",
);

const worldTime = createTimedWorld(Symbol(), {
  unit: "simulation ms",
  value: 10,
});
const input = result(worldTime.install({ id: Symbol(), initial: 5 }));
const fitted = result(worldTime.install({ id: Symbol(), initial: 0 }));
let paints = 0;
let fits = 0;
let steps = 0;
result(
  worldTime.edit((draft) => {
    draft.evolve(
      [whole(fitted, Object.is)],
      {
        initial: 0,
        evolve(prior, value: number) {
          steps++;
          return { next: prior, output: [value], needs: [] };
        },
      },
      [0],
      [accepted(input)],
      (value) => value,
    );
  }),
);
result(worldTime.time.advance(1));
let pattern = global;
function fitMark(value: number) {
  fits++;
  return world(value);
}
const fittedMark = fitMark(0.25);
function paint() {
  paints++;
  return pattern(fittedMark);
}
const first = paint();
const before = { fits, steps, paints, revision: worldTime.revision };
pattern = stripePhase(world(0.25), metre(1));
paints++;
const second = pattern(world(0.25));
result(worldTime.time.advance(360000));
check(
  first === 0.25 &&
    second === 0 &&
    paints === before.paints + 1 &&
    fits === before.fits &&
    steps === before.steps &&
    worldTime.revision === before.revision,
  "paint only",
);
result(worldTime.dispose());

function refuses(action: () => unknown) {
  try {
    action();
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
  throw Error("expected stripe refusal");
}
refuses(() => stripePhase(world(0), metre(0)));
refuses(() => stripePhase(world(0), px(1)));
refuses(() => global(world(Infinity)));
refuses(() => global({ ...world(0), x: "1" as unknown as number }));
refuses(() => {
  // @ts-expect-error A view pixel cannot be read as world metres.
  global(pixel(1, 2));
});
