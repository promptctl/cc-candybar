import {
  inducedMoment,
  sampleField,
  type Field,
  type Quantity,
} from "@promptctl/candymotion";

const at = { frame: "world", x: 0.5, y: 0 } as const;
const when = { unit: "simulation tick", value: 7 } as const;
const tesla = (value: number): Quantity<"T"> => ({ unit: "T", value });
const derivative = (value: number): Quantity<"T/m"> => ({
  unit: "T/m",
  value,
});
const susceptibility = { unit: "A·m²/T" as const, value: 12.5 };
const effort = inducedMoment(susceptibility);
susceptibility.value = 0;

for (const [field, gradient, expected] of [
  [0.4, 0.4, 2],
  [-0.4, -0.4, 2],
  [0.6, 0.4, 3],
  [-0.1, 0.4, -0.5],
  [0, 0.4, 0],
  [0.2, 0, 0],
] as const) {
  const flux: Field<Quantity<"T">> = {
    sample: (point, time) => tesla(field + (point.x - 0.5) * time.value),
  };
  const slope: Field<Quantity<"T/m">> = {
    sample: (_point, time) => derivative(gradient * (time.value / 7)),
  };
  const force = effort(
    sampleField(flux, at, when),
    sampleField(slope, at, when),
  );
  if (force.unit !== "N" || Math.abs(force.value - expected) > 1e-14)
    throw Error("incorrect signed induced force");
}

function refuses(run: () => unknown) {
  try {
    run();
  } catch {
    return;
  }
  throw Error("expected invalid induced response input to refuse");
}
refuses(() => {
  // @ts-expect-error A derivative is not a tesla sample.
  effort(derivative(0.4), derivative(0.4));
});
refuses(() => {
  // @ts-expect-error Flux without its derivative does not supply a force.
  effort(tesla(0.4));
});
refuses(() => effort(tesla(Infinity), derivative(0)));
const large = inducedMoment({ unit: "A·m²/T", value: Number.MAX_VALUE });
if (large(tesla(8), derivative(0.0625)).value !== Number.MAX_VALUE / 2)
  throw Error("a large intermediate moment erased a finite force");
if (large(tesla(1), derivative(1)).value !== Number.MAX_VALUE)
  throw Error("a representable maximum force refused");
const boundary = inducedMoment({ unit: "A·m²/T", value: 1 + Number.EPSILON });
refuses(() =>
  boundary(tesla(1 - Number.EPSILON / 2), derivative(Number.MAX_VALUE)),
);
const small = inducedMoment({ unit: "A·m²/T", value: Number.MIN_VALUE });
if (small(tesla(0.25), derivative(8)).value !== Number.MIN_VALUE * 2)
  throw Error("a small intermediate moment erased a finite force");
refuses(() => large(tesla(8), derivative(0.5)));
