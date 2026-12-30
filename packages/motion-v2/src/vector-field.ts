import type { Point, Tick, VectorReading, WorldVector } from "./description.js";
import {
  fieldComponents,
  fieldContext,
  requireVectorUnit,
  type Field,
} from "./field.js";
import { captureWorldPoint } from "./physical-point.js";
import { rotatedOffset } from "./planar.js";
import { rotated, rotation } from "./placement.js";

export interface VectorFieldPlacement<F extends symbol> {
  readonly frame: F;
  readonly origin: Point<"world">;
  readonly angle: number;
}

export type LocalVector<F extends symbol, U extends string> = VectorReading<
  F,
  U
>;

// The probe is a point relative to the source. The measured vector only rotates.
export function placedVectorField<
  const F extends symbol,
  const U extends string,
>(
  { frame, origin, angle }: VectorFieldPlacement<F>,
  unit: U,
  law: (
    at: Point<NoInfer<F>>,
    when: Tick,
  ) => LocalVector<NoInfer<F>, NoInfer<U>> | undefined,
): Field<WorldVector<U> | undefined> {
  if (typeof frame !== "symbol")
    throw RangeError("expected a local field frame");
  requireVectorUnit(unit);
  const centre = captureWorldPoint(origin);
  const axes = rotation(angle);
  const inverse = { cos: axes.cos, sin: -axes.sin };
  return Object.freeze<Field<WorldVector<U> | undefined>>({
    sample(point, time) {
      const { at, when } = fieldContext(point, time);
      const local = rotatedOffset(frame, centre, at, inverse);
      if (!Number.isFinite(local.x) || !Number.isFinite(local.y))
        throw RangeError("unrepresentable field probe");
      const measured = law(Object.freeze(local), when);
      if (measured === undefined) return;
      const [x, y] = fieldComponents(frame, unit, measured);
      const world = rotated({ x, y }, axes);
      if (!Number.isFinite(world.x) || !Number.isFinite(world.y))
        throw RangeError("unrepresentable world vector");
      return Object.freeze({
        frame: "world",
        x: Object.freeze({ unit, value: world.x }),
        y: Object.freeze({ unit, value: world.y }),
      });
    },
  });
}
