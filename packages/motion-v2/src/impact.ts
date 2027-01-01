import type * as R from "@promptctl/rapier2d-compat";
import {
  inUnit,
  type Interval,
  type Point,
  type Quantity,
  type Step,
} from "./description.js";
import { compare, pointAlong } from "./planar.js";
import { fraction } from "./binary.js";
import { locate } from "./region.js";
import { nearest } from "./rim.js";
import type { BodyId, PlateGeometry } from "./roster.js";

/** One new solved reaction, measured on the named plate's material rim. */
export interface Impact {
  readonly on: BodyId;
  readonly other: BodyId;
  readonly at: Point<symbol>;
  readonly normal: { readonly unit: "N s"; readonly value: number };
  readonly interval: Interval;
  readonly offset: Step;
}
export const noImpacts: readonly Impact[] = Object.freeze([]);

// [LAW:one-source-of-truth] Project within the measured native subshape,
// then interpolate its source vertices. A rounded world-space projection
// can choose the wrong side of a material corner.
export function impactWitness(
  plate: PlateGeometry,
  subshape: number,
  point: R.Vector,
  feature: number,
) {
  const surface = plate.rim[subshape];
  if (!surface?.vertices.length) throw Error("missing plate subshape");
  const { kind, vertices: rim } = surface;
  // Parry packs a vertex as 01 and a face as 11. Its cuboid IDs use
  // sign bits, and its polygon support features use alternating IDs.
  const code = feature & 0x3fffffff;
  const type = feature >>> 30;
  const vertex =
    type !== 1
      ? -1
      : kind === "cuboid"
        ? ([2, 3, 1, 0][code] ?? -1)
        : kind === "polygon"
          ? code / 2
          : code;
  const cuboidFace = (id: number) => {
    if (id < 4) return [1, 2, 3, 0][id] ?? -1;
    // The support face packs its two sign-bit vertex IDs into the payload.
    const ends = ((id >> 2) & 3) * 4 + (id & 3);
    return ({ 4: 2, 8: 1, 13: 3, 14: 0 } as Record<number, number>)[ends] ?? -1;
  };
  const face =
    type !== 3
      ? -1
      : kind === "cuboid"
        ? cuboidFace(code)
        : kind === "polygon"
          ? (code - 1) / 2
          : code;
  let at: Point<symbol> | undefined = rim[vertex]?.at;
  if (!at && vertex < 0)
    at = rim.find(({ native: p }) => p.x === point.x && p.y === point.y)?.at;
  if (!at) {
    let best: { distance: number; index: number; along: number } | undefined;
    for (let i = 0; i < rim.length; i++) {
      if (
        Number.isInteger(face) &&
        face >= 0 &&
        face < rim.length &&
        i !== face
      )
        continue;
      const a = rim[i]!.native,
        b = rim[(i + 1) % rim.length]!.native;
      const dx = b.x - a.x,
        dy = b.y - a.y;
      const along = Math.max(
        0,
        Math.min(
          1,
          ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy),
        ),
      );
      const distance =
        (point.x - (a.x + along * dx)) ** 2 +
        (point.y - (a.y + along * dy)) ** 2;
      if (!best || distance < best.distance)
        best = { distance, index: i, along };
    }
    if (!best) throw Error("missing plate face");
    at = pointAlong(
      rim[best.index]!.at,
      rim[(best.index + 1) % rim.length]!.at,
      fraction(best.along),
    );
  }
  return locate(plate.region, at) === "boundary"
    ? at
    : nearest(plate.region, at).points[0];
}

// [LAW:one-source-of-truth] Equal reactions use time, then the material
// point. The producer retains admission order for the final tie.
export function impactOn(impacts: readonly Impact[], on: BodyId) {
  let best: Impact | undefined;
  for (const impact of impacts) {
    if (impact.on !== on) continue;
    if (
      !best ||
      impact.normal.value > best.normal.value ||
      (impact.normal.value === best.normal.value &&
        (impact.offset.value < best.offset.value ||
          (impact.offset.value === best.offset.value &&
            compare(impact.at, best.at) < 0)))
    )
      best = impact;
  }
  return best;
}

/** Select a new reaction only when its normal impulse exceeds the rating. */
export function ratedImpact(
  impacts: readonly Impact[],
  on: BodyId,
  rating: Quantity<"N s">,
) {
  const limit = inUnit("N s", rating);
  if (limit < 0) throw RangeError("expected a nonnegative impulse rating");
  const impact = impactOn(impacts, on);
  return impact && impact.normal.value > limit ? impact : undefined;
}
