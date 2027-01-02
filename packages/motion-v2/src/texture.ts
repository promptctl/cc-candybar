export interface TextureCoordinate {
  readonly u: number;
  readonly v: number;
}

type Triple<T> = readonly [T, T, T];

// [LAW:one-source-of-truth] A texture is interpolated in the source's
// corner order, independent of the orientation of the result.
export function interpolateUV(
  [a, b, c]: Triple<TextureCoordinate>,
  [u, v, w]: Triple<number>,
): TextureCoordinate {
  return Object.freeze({
    u: u * a.u + v * b.u + w * c.u,
    v: u * a.v + v * b.v + w * c.v,
  });
}
