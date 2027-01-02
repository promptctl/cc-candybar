export interface TextureCoordinate {
  readonly u: number;
  readonly v: number;
}

type Triple<T> = readonly [T, T, T];

// [LAW:one-source-of-truth] A texture is interpolated in the source's
// corner order, independent of the orientation of the result.
export function interpolateUV(
  [a, b, c]: Triple<TextureCoordinate>,
  interpolate: (a: number, b: number, c: number) => number,
): TextureCoordinate {
  return Object.freeze({
    u: interpolate(a.u, b.u, c.u),
    v: interpolate(a.v, b.v, c.v),
  });
}
