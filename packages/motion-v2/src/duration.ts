// Convert a supplied decimal duration once at the host boundary. Alignment
// uses powers of ten so grouping identical elapsed inputs cannot lose a step.
export interface Duration {
  readonly units: bigint;
  readonly places: number;
}
export function duration(ms: number): Duration {
  if (!Number.isFinite(ms) || ms < 0)
    throw RangeError("expected nonnegative elapsed milliseconds");
  const [digits = "", power = "0"] = String(ms).split("e");
  const [whole = "0", part = ""] = digits.split(".");
  const offset = part.length - Number(power);
  return {
    units: BigInt(whole + part) * 10n ** BigInt(Math.max(-offset, 0)),
    places: Math.max(offset, 0),
  };
}
// A remainder can fall strictly between adjacent representable numbers.
export function milliseconds({ units, places }: Duration) {
  if (!places) return String(units);
  const digits = String(units).padStart(places + 1, "0");
  const tail = digits.slice(-places).replace(/0+$/, "");
  return digits.slice(0, -places) + (tail ? "." + tail : "");
}
export function scaled(elapsed: Duration, rate: Duration): Duration {
  return {
    units: elapsed.units * rate.units,
    places: elapsed.places + rate.places,
  };
}
function aligned(...values: Duration[]) {
  const places = Math.max(...values.map((v) => v.places));
  return {
    places,
    units: (v: Duration) => v.units * 10n ** BigInt(places - v.places),
  };
}

// [LAW:one-source-of-truth] A lifetime ends on the first grid boundary at
// or after its duration, using the same decimal clock as emission credit.
export function durationSteps(lifetime: Duration, step: Duration) {
  const { units } = aligned(lifetime, step);
  const interval = units(step);
  if (!interval) throw RangeError("expected a positive simulation step");
  const steps = (units(lifetime) + interval - 1n) / interval;
  if (steps > BigInt(Number.MAX_SAFE_INTEGER))
    throw RangeError("unrepresentable lifetime");
  return Number(steps);
}

export function delay(
  steps: number,
  step: Duration,
  part: Duration,
  rate: Duration,
) {
  const { units } = aligned(step, part, rate);
  const remaining = BigInt(steps) * units(step) - units(part);
  const speed = units(rate);
  // Divide in decimal before converting the final host estimate. The
  // scaled numerator and denominator can independently exceed Number.
  const places = Math.max(
    0,
    String(speed).length - String(remaining).length + 18,
  );
  let value = Number(
    milliseconds({
      units: (remaining * 10n ** BigInt(places)) / speed,
      places,
    }),
  );
  // The host feeds the numeric delay back as a decimal duration. If
  // rounding would request an early wake, ask for the next positive
  // float. The clock never rounds the elapsed time it actually receives.
  if (Number.isFinite(value)) {
    const delivered = duration(value);
    if (delivered.units * speed < remaining * 10n ** BigInt(delivered.places)) {
      const bits = new DataView(new ArrayBuffer(8));
      bits.setFloat64(0, value);
      bits.setBigUint64(0, bits.getBigUint64(0) + 1n);
      value = bits.getFloat64(0);
    }
  }
  if (!Number.isFinite(value)) throw RangeError("unrepresentable host delay");
  return value;
}
export function accumulate(
  previous: Duration,
  elapsed: Duration,
  step: Duration,
) {
  const { places, units } = aligned(previous, elapsed, step);
  const total = units(previous) + units(elapsed),
    interval = units(step);
  return {
    steps: Number(total / interval),
    remainder: { units: total % interval, places },
  };
}
