import type { Point, Quantity } from "@promptctl/candymotion";

// Storage may carry drawing data alongside a physical reading.
export function point({ frame, x, y }: Point<"world">): Point<"world"> {
  return { frame, x, y };
}
export function quantity<U extends string>({
  unit,
  value,
}: Quantity<U>): Quantity<U> {
  return { unit, value };
}

// A world-space application point and projected area for incidence along +x.
export interface Surface {
  readonly at: Point<"world">;
  readonly projectedArea: Quantity<"m²">;
}
