import {
  materialFrame,
  materialSpans,
  type Placement,
  type Point,
  type Region,
} from "@promptctl/candymotion";

// A sensor and a printed letter can ask about the same placed material.
// Only the recipient decides what the crossed material does to its signal.
export function stencil<S extends symbol>(
  id: symbol,
  shape: Region<S>,
  origin: Point<NoInfer<S>>,
  metresPerUnit: number,
) {
  const layout = materialFrame(origin, metresPerUnit);
  return (
    { x, y, angle }: Placement,
    from: Point<"world">,
    to: Point<"world">,
  ) => {
    const pose = { x, y, angle };
    const spans = materialSpans(
      shape,
      layout.fromWorld(from, pose),
      layout.fromWorld(to, pose),
    );
    const world = (p: Point<S>) => layout.world(p, pose);
    return Object.freeze({ caster: id, spans, metresPerUnit, world });
  };
}
