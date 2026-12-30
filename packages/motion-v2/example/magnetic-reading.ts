import {
  captureWorldPoint,
  sampleField,
  type Field,
  type InputAt,
  type Point,
  type Tick,
  type Watch,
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

export function observeFlux<W extends symbol, Value extends number>(
  watch: Watch<W, { readonly tick: Tick }>,
  input: InputAt<W, Value, "accepted">,
  at: Point<"world">,
  fieldAt: (value: Value) => MagneticField,
  publish: (reading: {
    readonly source: Value;
    readonly when: Tick;
    readonly flux: ReturnType<typeof measureFlux>;
  }) => void,
) {
  const point = captureWorldPoint(at);
  return watch(
    [input],
    (value) => value,
    ({ result: source, tick: when }) => {
      const flux = measureFlux({ field: fieldAt(source), at: point, when });
      publish({ source, when, flux });
    },
  );
}
