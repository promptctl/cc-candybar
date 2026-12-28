import type { Face, Partition, SurfacePoint } from "@promptctl/candymotion";

// [LAW:types-are-the-program] A required connection moves with the split or stays intact.
export function support<S extends symbol, R extends symbol>(
  original: SurfacePoint<S>,
  mapping: Pick<Partition<S, R>, "survivors"> | undefined,
  preferred?: Face<NoInfer<R>>,
) {
  if (!mapping) return { split: false, anchor: original } as const;
  const matches = mapping.survivors(original);
  switch (matches.kind) {
    case "missing":
      return { split: false, anchor: original } as const;
    case "unique":
      return { split: true, anchor: matches.value } as const;
    case "shared": {
      const chosen = matches.choices.find(
        ({ face }) =>
          face.id === preferred?.id &&
          face.representation === preferred.representation,
      );
      return chosen
        ? ({ split: true, anchor: chosen } as const)
        : ({ split: false, anchor: original } as const);
    }
  }
}
