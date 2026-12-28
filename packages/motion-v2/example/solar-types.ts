import type { Point, Quantity } from "@promptctl/candymotion";

// A world-space application point and projected area for incidence along +x.
export interface Surface {
  readonly at: Point<"world">;
  readonly projectedArea: Quantity<"m²">;
}
