import type {
  Operation,
  Partition,
  SurfacePoint,
} from "@promptctl/candymotion";

// [LAW:locality-or-seam] A captured sampler only needs the backward query.
// The host has already shaped the cluster into separate outlines.
export function lettering<S extends symbol, R extends symbol>(
  { sourceAt }: Pick<Partition<S, R>, "sourceAt">,
  cluster: {
    text: string;
    accent: object;
    ink: Operation<SurfacePoint<S>, string>;
  },
  edge: string,
) {
  return {
    text: cluster.text,
    accent: cluster.accent,
    sample(at: SurfacePoint<R>) {
      const from = sourceAt(at);
      return from === "new surface" ? edge : cluster.ink(from);
    },
  };
}
