// Convert a supplied decimal duration once at the host boundary. Alignment
// uses powers of ten so grouping identical elapsed inputs cannot lose a step.
export type Duration = { readonly units: bigint; readonly places: number };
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
export function accumulate(
  previous: Duration,
  elapsed: Duration,
  step: Duration,
) {
  const places = Math.max(previous.places, elapsed.places, step.places);
  const units = (v: Duration) => v.units * 10n ** BigInt(places - v.places);
  const total = units(previous) + units(elapsed),
    interval = units(step);
  return {
    steps: Number(total / interval),
    remainder: { units: total % interval, places },
  };
}
