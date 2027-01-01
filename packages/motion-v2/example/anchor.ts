import {
  captureFace,
  captureSurfacePoint,
  selectSurfacePoint,
  type Face,
  type Partition,
  type SurfacePoint,
} from "@promptctl/candymotion";

// [LAW:types-are-the-program] A required connection moves with the split or stays intact.
export function support<S extends symbol, R extends symbol>(
  original: SurfacePoint<S>,
  mapping: Pick<Partition<S, R>, "survivors"> | undefined,
  preferred?: Face<NoInfer<R>>,
) {
  const held = {
    split: false,
    anchor: captureSurfacePoint<S>(original),
  } as const;
  if (!mapping) return held;
  // The selection can borrow the same cursor the mapping will traverse.
  const choice = preferred && captureFace(preferred);
  const chosen = selectSurfacePoint(mapping.survivors(held.anchor), choice);
  return chosen ? ({ split: true, anchor: chosen } as const) : held;
}
