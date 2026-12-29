import type {
  Operation,
  Partition,
  SurfacePoint,
} from "@promptctl/candymotion";

// [LAW:one-way-deps] Only the lettering author knows how to shade exposed material.
export function lettering<S extends symbol, R extends symbol, Color>(
  mapping: Pick<Partition<S, R>, "sourceAt">,
  sample: Operation<SurfacePoint<S>, Color>,
  edge: Color,
): Operation<SurfacePoint<R>, Color | undefined> {
  return (point) => {
    const source = mapping.sourceAt(point);
    if (source === undefined) return undefined;
    return source === "new surface" ? edge : sample(source);
  };
}
