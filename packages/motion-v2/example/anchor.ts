import {
  captureSurfacePoint,
  captureFace,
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
  const matches = mapping.survivors(held.anchor);
  if (matches.kind === "missing") return held;
  const chosen =
    matches.kind === "unique"
      ? matches.value
      : matches.choices.find(
          ({ face }) =>
            face.id === choice?.id &&
            face.representation === choice.representation,
        );
  return chosen
    ? ({ split: true, anchor: captureSurfacePoint<R>(chosen) } as const)
    : held;
}
