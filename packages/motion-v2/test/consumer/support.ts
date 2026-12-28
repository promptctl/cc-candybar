import type { Partition, SurfacePoint } from "@promptctl/candymotion";

// [LAW:dataflow-not-control-flow] The proposed sheet and its support are one decision.
// An unresolved attachment leaves the previous sheet in use.
export function cut<S extends symbol, R extends symbol>(
  current: { shape: S; anchor: SurfacePoint<S> },
  result: R,
  { survivors }: Pick<Partition<S, R>, "survivors">,
  choice?: symbol | "release",
) {
  const match = survivors(current.anchor);
  if (match.kind === "unique") return { shape: result, anchor: match.value };
  if (choice === "release") return { shape: result, anchor: undefined };
  if (match.kind === "shared") {
    const anchor = match.choices.find((point) => point.face.id === choice);
    if (anchor) return { shape: result, anchor };
  }
  return current;
}
