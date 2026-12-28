import {
  locate,
  Region,
  boundaryNormal,
  type Point,
} from "@promptctl/candymotion";

function direction<R extends symbol>(
  part: Region<R>,
  at: Point<NoInfer<R>>,
  x: number,
  y: number,
) {
  const result = boundaryNormal(part, at);
  if (
    result.kind !== "unique" ||
    result.value.frame !== part.representation ||
    Math.abs(result.value.x - x) > 1e-14 ||
    Math.abs(result.value.y - y) > 1e-14
  )
    throw Error("wrong boundary direction");
}
const local = Symbol("part"),
  moved = Symbol("rotated");
const p = (x: number, y: number): Point<typeof local> => ({
  frame: local,
  x,
  y,
});
const rotate = ({ x, y }: Point<typeof local>): Point<typeof moved> => ({
  frame: moved,
  x: 10 - y,
  y: x - 4,
});
for (const reverse of [false, true]) {
  const loops = [
    [p(0, 0), p(4, 0), p(4, 4), p(0, 4)],
    [p(1, 1), p(3, 1), p(3, 3), p(1, 3)],
  ];
  if (reverse) for (const loop of loops.reverse()) loop.reverse();
  const ring = new Region(local, loops);
  direction(ring, p(1, 2), 1, 0);
  direction(ring, p(0, 2), -1, 0);
  const rotated = new Region(
    moved,
    loops.map((loop) => loop.map(rotate)),
  );
  direction(rotated, rotate(p(1, 2)), 0, 1);
  direction(rotated, rotate(p(0, 2)), 0, -1);
  const corner = boundaryNormal(ring, p(1, 1));
  if (
    corner.kind !== "shared" ||
    corner.choices.length !== 2 ||
    !corner.choices.some((n) => n.x === 1 && n.y === 0) ||
    !corner.choices.some((n) => n.y === 1 && n.x === 0)
  )
    throw Error("missing corner choice");
  if (boundaryNormal(ring, p(2, 2)).kind !== "missing")
    throw Error("normal inside void");
  function wrongFrame() {
    // @ts-expect-error The point belongs to another representation.
    boundaryNormal(ring, rotate(p(1, 2)));
  }
  void wrongFrame;
}
const wedge = new Region(local, [[p(0, 0), p(3, 0), p(0, 2)]]);
direction(wedge, p(1.5, 1), 2 / Math.sqrt(13), 3 / Math.sqrt(13));

// These consecutive edges point in exactly the same direction. Computing
// (1,4)/sqrt(17) and (3,12)/sqrt(153) separately rounds them differently.
const run = [p(0, 0), p(1, 4), p(4, 16), p(0, 16)];
for (let start = 0; start < run.length; start++) {
  const region = new Region(local, [
    run.slice(start).concat(run.slice(0, start)),
  ]);
  direction(region, p(1, 4), 4 / Math.sqrt(17), -1 / Math.sqrt(17));
}

// Alternate material and void at each successive perimeter.
const nested = new Region(
  local,
  [1, 3, 4, 2].map((r) => [p(-r, -r), p(r, -r), p(r, r), p(-r, r)]),
);
for (const r of [1, 2, 3, 4]) {
  const sign = r % 2 ? -1 : 1;
  const wall = p(r, 0);
  direction(nested, wall, sign, 0);
  if (
    locate(nested, wall) !== "boundary" ||
    locate(nested, p(r - sign * 0.25, 0)) !== "material" ||
    locate(nested, p(r + sign * 0.25, 0)) === "material"
  )
    throw Error("direction disagrees with material");
  const extension = p(r, 5);
  if (
    locate(nested, extension) !== "exterior" ||
    boundaryNormal(nested, extension).kind !== "missing"
  )
    throw Error("infinite edge");
}

for (const t of [2 ** -530, 2 ** -540]) {
  const sliver = new Region(local, [[p(0, 0), p(t, t), p(0, 1)]]);
  for (const [at, kind] of [
    [p(t / 4, t / 2), "material"],
    [p(t / 2, t / 4), "exterior"],
    [p(t / 2, t / 2), "boundary"],
  ] as const) {
    if (
      locate(sliver, at) !== kind ||
      (boundaryNormal(sliver, at).kind === "missing") !== (kind !== "boundary")
    )
      throw Error("underflow at short edge");
  }
}
const tiny = 2 * Number.MIN_VALUE;
const notch = new Region(local, [
  [p(0, 0), p(tiny, tiny), p(1, 0), p(1, 1), p(0, 1)],
]);
direction(notch, p(tiny / 2, tiny / 2), Math.SQRT1_2, -Math.SQRT1_2);
const max = Number.MAX_VALUE;
const wide = new Region(local, [[p(-max, -max), p(max, max), p(-max, max)]]);
direction(wide, p(0, 0), Math.SQRT1_2, -Math.SQRT1_2);
