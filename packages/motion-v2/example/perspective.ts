import {
  perspective,
  Region,
  type FaceHit,
  type Matches,
  type PlacedFace,
  type Point,
  type SpatialPlane,
  type Quantity,
  type XYZ,
} from "@promptctl/candymotion";

const left = Symbol("left");
const right = Symbol("right");
const frame = Symbol("card");
const px = (value: number): Quantity<"px"> => ({ unit: "px", value });
const viewport = { width: px(200), height: px(120), focalLength: px(100) };
const a = perspective(left, [0, 0, 0], viewport);
const b = perspective(right, [1, 0, 0], viewport);
const pixel = (x: number, y = 60): Point<typeof left> => ({
  frame: left,
  x,
  y,
});
const at = (x: number, y: number): Point<typeof frame> => ({ frame, x, y });
const flat: SpatialPlane<typeof frame> = {
  frame,
  origin: [0, 0, 4],
  u: [1, 0, 0],
  v: [0, 1, 0],
};
function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error(reason);
}
function refuses(query: () => unknown) {
  try {
    query();
  } catch (cause) {
    if (cause instanceof RangeError) return;
    throw cause;
  }
  throw Error("expected refusal");
}

// A ruler can use the plane alone. A skew basis rules out dotting
// independently against two supposedly perpendicular axes.
function measure(
  point: XYZ,
  x: number,
  otherX: number,
  y: number,
  plane: SpatialPlane<typeof frame>,
  u: number,
  v: number,
) {
  const p = a.project(point),
    q = b.project(point);
  check(p?.x === x && q?.x === otherX && p.y === y && q.y === y, "projection");
  for (const hit of [a.ray(p)?.intersect(plane), b.ray(q)?.intersect(plane)]) {
    check(
      hit?.local.frame === frame && hit.local.x === u && hit.local.y === v,
      "ruler",
    );
    check(hit.depth.unit === "m" && hit.depth.value === point[2], "depth");
  }
}
measure([2, 0, 4], 150, 125, 60, flat, 2, 0);
// A provider can iterate in a different order. XYZ names the three slots.
const borrowed = Object.assign([2, 0, 4] as const, {
  *[Symbol.iterator]() {
    yield 1;
    yield 0;
    yield 4;
  },
});
measure(borrowed, 150, 125, 60, flat, 2, 0);
const far: SpatialPlane<typeof frame> = { ...flat, origin: [0, 0, 8] };
measure([2, 0, 8], 125, 112.5, 60, far, 2, 0);
measure([2, 1, 8], 125, 112.5, 47.5, far, 2, 1);
measure(
  [1, 0.5, 4],
  125,
  100,
  47.5,
  { ...flat, u: [2, 0, 0], v: [1, 1, 0] },
  0.25,
  0.5,
);
check(
  a.project([-5, 3, 5])?.x === 0 &&
    !a.project([5, 0, 5]) &&
    !a.project([0, -3, 5]),
  "edges",
);
check(
  !a.project([0, 0, -1]) && !a.project([0, 0, 0]) && !a.ray(pixel(200)),
  "clip",
);
const straight = a.ray(pixel(100))!;
check(!straight.intersect({ ...flat, u: [0, 0, 1] }), "parallel");
check(!straight.intersect({ ...flat, origin: [0, 0, -2] }), "behind");
refuses(() => straight.intersect({ ...flat, u: flat.v }));
refuses(() => perspective(left, [0, 0, 0], { ...viewport, width: px(0) }));
refuses(() => a.project([0, NaN, 4]));
refuses(() => {
  // @ts-expect-error A pixel belongs to its own view.
  a.ray(b.project([0, 0, 4])!);
});

const square = (r: number) => [at(-r, -r), at(r, -r), at(r, r), at(-r, r)];
const solid = new Region(frame, [square(1)]);
const turning = Symbol("turning"),
  fixed = Symbol("fixed");
type Card = PlacedFace<typeof frame>;
function card(id: symbol, plane: Card["plane"], region = solid): Card {
  return { face: { id, representation: frame, domain: "face" }, plane, region };
}
const back = card(fixed, flat);
const cosine = Math.SQRT1_2;
const tilted = (slope: number) =>
  card(turning, { ...flat, u: [cosine, 0, slope * cosine] });
const first = tilted(-1),
  second = tilted(1);
function choose(
  front: Card,
  x: number,
  id: symbol | undefined,
  local?: number,
  depth?: number,
) {
  const ray = a.ray(pixel(x))!;
  for (const pair of [
    [front, back],
    [back, front],
  ]) {
    const hit = ray.frontmost(pair);
    if (!id) {
      check(hit.kind === "missing", "outside both finite faces");
      continue;
    }
    check(hit.kind === "unique" && hit.value.face.id === id, "front face");
    check(
      hit.value.local.frame === frame && hit.value.local.y === 0,
      "local frame",
    );
    if (local !== undefined)
      check(Math.abs(hit.value.local.x - local) < 1e-14, "local mark");
    if (depth !== undefined)
      check(hit.value.depth.value === depth, "front depth");
  }
}
choose(first, 110, turning, (4 * Math.SQRT2) / 11, 40 / 11);
choose(second, 110, fixed, 0.4, 4);
check(a.ray(pixel(123))!.intersect(first.plane)!.local.x > 1, "extended plane");
choose(first, 123, fixed, 0.92);
choose(first, 126, undefined);
// The ruler cannot report this local offset, but a finite card this
// narrow cannot cover the ray, even if it is visited before the winner.
const narrow: Card["plane"] = { ...far, u: [Number.MIN_VALUE, 0, 0] };
refuses(() => a.ray(pixel(110))!.intersect(narrow));
choose(card(turning, narrow), 110, fixed, 0.4, 4);
for (const pair of [
  [first, back],
  [back, first],
]) {
  const tie = straight.frontmost(pair);
  check(
    tie.kind === "shared" &&
      new Set(tie.choices.map((p) => p.face.id)).size === 2,
    "tie",
  );
}
const next = 100 + 2 ** -46;
choose(tilted(-1 / 8), next, turning, undefined, 4);
choose(tilted(1 / 8), next, fixed, undefined, 4);

const near: Card["plane"] = { ...flat, origin: [0, 0, 2] };
const ring = new Region(frame, [square(1), square(0.25)]);
choose(card(turning, near, ring), 100, fixed, 0);
choose(card(turning, near, ring), 112.5, turning, 0.25);
const small = new Region(frame, [square(0.5)]);
for (const dx of [-(2 ** -58), 0, 2 ** -58]) {
  const shifted = card(turning, { ...near, origin: [dx, 0, 2] }, small);
  check(
    a.ray(pixel(125))!.intersect(shifted.plane)!.local.x === 0.5,
    "rounded edge",
  );
  choose(shifted, 125, dx < 0 ? fixed : turning);
}
// Two stocks can use the same face key. Each has its own local ruler.
const other = Symbol("other stock");
const label: PlacedFace<typeof other> = {
  face: { ...back.face, representation: other },
  plane: { ...near, frame: other, u: [0.5, 0, 0] },
  region: new Region(other, [
    square(1).map(({ x, y }) => ({ frame: other, x, y })),
  ]),
};
const mixed: Matches<FaceHit<typeof frame | typeof other>> = a
  .ray(pixel(110))!
  .frontmost([back, label]);
check(
  mixed.kind === "unique" &&
    mixed.value.face.representation === other &&
    mixed.value.local.frame === other &&
    mixed.value.local.x === 0.4,
  "pick in the winning stock's units",
);
refuses(() => {
  // @ts-expect-error A different stock's plane cannot position this face.
  straight.frontmost([{ ...back, plane: label.plane }]);
});
refuses(() => {
  // @ts-expect-error Each outline must belong to its own face even in a mixed list.
  straight.frontmost([label, { ...back, region: label.region }]);
});

// The author can lend one changing row. The query retains the face chosen
// before the cursor advanced, without consulting any display properties.
for (const count of [0, 1, 32]) {
  let visited = 0;
  function* rows() {
    const face = { ...back.face };
    for (let i = 0; i < count; i++) {
      visited++;
      face.id = i === 0 ? turning : Symbol();
      yield {
        face,
        region: solid,
        plane: i === 0 ? near : flat,
        get tint(): never {
          throw Error("paint read");
        },
      };
    }
    face.id = fixed;
  }
  const selection = straight.frontmost(rows());
  check(visited === count, "visited supplied faces");
  check(
    count
      ? selection.kind === "unique" && selection.value.face.id === turning
      : selection.kind === "missing",
    "retained result",
  );
}
