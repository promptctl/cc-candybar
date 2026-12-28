import { Region, boundaryNormal, type Point } from "@promptctl/candymotion";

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
