import { Region, locate, measure, type Point } from "@promptctl/candymotion";

const stock = Symbol("sheet");
function verify<R extends symbol>(
  part: Region<R>,
  expected: number,
  cx: number,
  cy: number,
) {
  const { area, centroid } = measure(part);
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
