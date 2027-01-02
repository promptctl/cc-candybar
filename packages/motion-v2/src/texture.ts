import { barycentric, type Place } from "./planar.js";

export interface TextureCoordinate {
  readonly u: number;
  readonly v: number;
}

type Corner = Place & TextureCoordinate;

// [LAW:one-source-of-truth] A texture is interpolated in the source's
// corner order, independent of the orientation of the result.
export function sampleTexture(
  corners: readonly [Corner, Corner, Corner],
  point: Place,
): TextureCoordinate | undefined {
  const a = corners[0],
    b = corners[1],
    c = corners[2];
  const interpolate = barycentric(a, b, c, point);
  if (!interpolate) return;
  return Object.freeze({
    u: interpolate(a.u, b.u, c.u),
    v: interpolate(a.v, b.v, c.v),
  });
}
