import {
  area as areaOnly,
  Region,
  locate,
  measure,
  type Point,
} from "@promptctl/candymotion";

const stock = Symbol("sheet");
function verify<R extends symbol>(
  part: Region<R>,
  expected: number,
  cx: number,
  cy: number,
) {
  const { area, centroid } = measure(part);
  if (areaOnly(part) !== area) throw Error("inconsistent area");
  const inRange = (actual: number, target: number) =>
    Math.abs(actual - target) <=
    2 * Number.EPSILON * Math.max(Math.abs(target), 1);
  if (
    !inRange(area, expected) ||
    centroid.frame !== part.representation ||
    !inRange(centroid.x, cx) ||
    !inRange(centroid.y, cy)
  )
    throw Error("wrong planar measurement " + [area, centroid.x, centroid.y]);
  return centroid;
}
for (const scale of [1, 2]) {
  for (const t of [0, 2 ** 28]) {
    const at = (x: number, y: number): Point<typeof stock> => ({
      frame: stock,
      x: t + scale * x,
      y: -t + scale * y,
    });
    function square(lo: number, hi: number) {
      return [at(lo, lo), at(hi, lo), at(hi, hi), at(lo, hi)];
    }
    const outside = square(0, 4),
      opening = square(1, 3);
    const ring = new Region(stock, [opening, outside]);
    const center = verify(ring, 12 * scale ** 2, t + 2 * scale, -t + 2 * scale);
    if (locate(ring, center) !== "void") throw Error("incorrect ring interior");
    verify(
      new Region(stock, [outside, square(1, 2)]),
      15 * scale ** 2,
      t + (scale * 61) / 30,
      -t + (scale * 61) / 30,
    );
    verify(
      new Region(stock, [outside, opening, square(5, 6)]),
      13 * scale ** 2,
      t + (scale * 29.5) / 13,
      -t + (scale * 29.5) / 13,
    );
    const flag = Symbol("flag");
    function* triangle() {
      for (const [x, y] of [
        [0, 0],
        [3, 0],
        [0, 2],
      ] as const)
        yield {
          frame: flag as typeof flag,
          x: t + scale * x,
          y: -t + scale * y,
        };
    }
    const part = new Region(flag, [triangle()]);
    const point = verify(part, 3 * scale ** 2, t + scale, -t + (scale * 2) / 3);
    function wrong() {
      // @ts-expect-error A centroid in flag coordinates is not a sheet point.
      locate(ring, point);
    }
    void wrong;
  }
}

const point = (x: number, y: number): Point<typeof stock> => ({
  frame: stock,
  x,
  y,
});
// The robust determinant is also needed when the local origin is zero.
const n = 2 ** 27;
verify(
  new Region(stock, [[point(0, 0), point(n, n + 1), point(n - 1, n)]]),
  0.5,
  (2 * n - 1) / 3,
  (2 * n + 1) / 3,
);
// Moving a different island to the front must not move the centroid.
for (const t of [2 ** 27, 2 ** 53]) {
  const islands = [-t, t, 0].map((x) => [
    point(x, 0),
    point(x + 4, 0),
    point(x, 2),
  ]);
  verify(new Region(stock, islands), 12, 4 / 3, 2 / 3);
  verify(new Region(stock, islands.reverse()), 12, 4 / 3, 2 / 3);
}

// A unit island must survive cancellation of two much larger areas.
const square = (x: number, y: number, w: number) => [
  point(x, y),
  point(x + w, y),
  point(x + w, y + w),
  point(x, y + w),
];
const outer = square(0, 0, n),
  inner = square(1, 1, n - 2),
  island = square(2 * n, 0, 1);
for (const contours of [
  [outer, inner, island],
  [outer, island, inner],
  [island, inner, outer],
])
  verify(
    new Region(stock, contours),
    4 * n - 3,
    n / 2 + (1.5 * n + 0.5) / (4 * n - 3),
    n / 2 + (0.5 - 0.5 * n) / (4 * n - 3),
  );

// A square coordinate unit can fit even when a cubic moment cannot.
const span = 2 ** 360;
const large = new Region(stock, [square(0, 0, span)]);
verify(large, span ** 2, span / 2, span / 2);

// Both loops are exact binary coordinates. Their areas round before
// subtraction in a floating-point shoelace sum, regardless of summation.
const s = 2 ** -52,
  w = 1.5,
  h = 1.5 + 2 * s;
function inset(d: number) {
  return [point(d, d), point(w - d, d), point(w - d, h - d), point(d, h - d)];
}
for (let i = 0; i < 4; i++) {
  const face = inset(0);
  const part = new Region(stock, [
    face.slice(i).concat(face.slice(0, i)),
    inset(s),
  ]);
  if (areaOnly(part) !== 6 * s) throw Error("thin frame lost material");
  verify(part, 6 * s, w / 2, h / 2);
}

for (const dx of [2 ** -511, 2 ** -512]) {
  const squareWithSlant = new Region(stock, [
    [point(0, 0), point(1, 0), point(1, 1), point(dx, 1)],
  ]);
  verify(squareWithSlant, 1, 0.5, 0.5);
}

// Positive and negative centroids, including the tie on either side
// of one ulp of the measured area at 1.
for (const sign of [1, -1]) {
  for (const i of [1, 3]) {
    const dx = i * 2 ** -53;
    const part = new Region(stock, [
      [point(0, 0), point(sign, 0), point(sign, 1), point(sign * dx, 1)],
    ]);
    const expected = i === 1 ? 1 : 1 - 2 ** -52;
    if (
      areaOnly(part) !== expected ||
      Math.sign(measure(part).centroid.x) !== sign
    )
      throw Error("incorrect final rounding");
  }
}
