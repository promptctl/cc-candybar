import type {
  Operation,
  Partition,
  SurfacePoint,
} from "@promptctl/candymotion";

// [LAW:locality-or-seam] Only the sampling operation changes when the host
// clips a cluster. Its shaping, accent outlines and ink format stay private.
export function clip<S extends symbol, R extends symbol, Ink>(
  sourceAt: Partition<S, R>["sourceAt"],
  sample: Operation<SurfacePoint<S>, Ink>,
  edge: Ink,
): Operation<SurfacePoint<R>, Ink> {
  return (at) => {
    const from = sourceAt(at);
    return from === "new surface" ? edge : sample(from);
  };
}
