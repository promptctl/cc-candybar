import type { Operation, Point, Quantity } from "@promptctl/candymotion";

export type Surface = {
  readonly at: Point<"world">;
  readonly projectedArea: Quantity<"m²">;
};
export type Intensity = Quantity<"W/m²">;
type Inputs = { readonly surface: Surface; readonly intensity: Intensity };
export type Load = {
  readonly at: Point<"world">;
  readonly x: Quantity<"N">;
  readonly y: Quantity<"N">;
};

// A fully absorbed beam travelling in the positive x direction.
export const radiationPressure: Operation<Inputs, Load> = ({
  surface,
  intensity,
}) => ({
  at: surface.at,
  x: {
    unit: "N",
    value: (intensity.value / 299792458) * surface.projectedArea.value,
  },
  y: { unit: "N", value: 0 },
});
