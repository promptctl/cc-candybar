import {
  sampleField,
  type Field,
  type Point,
  type Tick,
  type WorldVector,
} from "@promptctl/candymotion";

export type MagneticField = Field<WorldVector<"T"> | undefined>;
export const probePoint = (x: number, y: number): Point<"world"> =>
  Object.freeze({ frame: "world", x, y });

export function measureFlux({
  field,
  at,
  when,
}: {
  readonly field: MagneticField;
  readonly at: Point<"world"> | undefined;
  readonly when: Tick;
}) {
  if (!at) return;
  const reading = sampleField(field, at, when);
  if (reading === undefined) return;
  const { unit: horizontal, value: x } = reading.x;
  const { unit: vertical, value: y } = reading.y;
  if (
    reading.frame !== "world" ||
    horizontal !== "T" ||
    vertical !== "T" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  )
    throw RangeError("expected a finite world vector in tesla");
  return Object.freeze({
    x,
    y,
    magnitude: Math.hypot(x, y),
    bearing: x === 0 && y === 0 ? undefined : Math.atan2(y, x),
  });
}
