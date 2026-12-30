import { rootRatio, squaredLength } from "./binary.js";
import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { common, coordinates } from "./planar.js";
import { edges, locate, type Region } from "./region.js";

type Coordinates = ReturnType<typeof coordinates>;
type Square = readonly [numerator: bigint, denominator: bigint];

function segmentSquare(
  at: Coordinates,
  a: Coordinates,
  b: Coordinates,
): Square {
  const scale = common(at[2], common(a[2], b[2]));
  const i = scale / at[2];
  const j = scale / a[2];
  const k = scale / b[2];
  const x = at[0] * i - a[0] * j;
  const y = at[1] * i - a[1] * j;
  const dx = b[0] * k - a[0] * j;
  const dy = b[1] * k - a[1] * j;
  const along = x * dx + y * dy;
  const units = scale * scale;
  if (along <= 0n) return [squaredLength(x, y), units];
  const length = squaredLength(dx, dy);
  if (along >= length) return [squaredLength(x - dx, y - dy), units];
  return [(x * dy - y * dx) ** 2n, length * units];
}

/** Signed length in the region's frame units. */
export function signedDistance<R extends symbol>(
  region: Region<R>,
  at: Point<NoInfer<R>>,
): number {
  const point = capturePoint(region.representation, at);
  const where = locate(region, point);
  if (where === "boundary") return 0;
  const p = coordinates(point);
  let best: Square | undefined;
  for (const contour of region.contours)
    for (const [a, b] of edges(contour)) {
      const candidate = segmentSquare(p, coordinates(a), coordinates(b));
      if (!best || candidate[0] * best[1] < best[0] * candidate[1])
        best = candidate;
    }
  const distance = rootRatio(...best!);
  if (!(distance > 0) || !Number.isFinite(distance))
    throw new RangeError("unrepresentable rim distance");
  return where === "material" ? -distance : distance;
}
