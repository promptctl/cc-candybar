import { barycentric, type Place } from "./planar.js";

export interface TextureCoordinate {
  readonly u: number;
  readonly v: number;
}

type Triple<T> = readonly [T, T, T];

// [LAW:one-source-of-truth] A texture is interpolated in the source's
// corner order, independent of the orientation of the result.
export function sampleTexture(
  [p, q, r]: Triple<Place>,
  [a, b, c]: Triple<TextureCoordinate>,
  point: Place,
): TextureCoordinate | undefined {
  const interpolate = barycentric(p, q, r, point);
  if (!interpolate) return;
  return Object.freeze({
    u: interpolate(a.u, b.u, c.u),
    v: interpolate(a.v, b.v, c.v),
  });
}
