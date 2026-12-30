import { captureQuantity, inUnit, type Quantity } from "./description.js";

function attenuate(entry: number, depth: number) {
  if (depth <= 1022 * Math.LN2) return entry * Math.exp(-depth);
  // The surviving fraction alone would be subnormal or zero. Apply
  // four equal path segments so the entry intensity carries the scale.
  const quarter = Math.exp(-depth / 4);
  return entry * quarter * quarter * quarter * quarter;
}

/** Beer–Lambert attenuation of one band, starting inside the material. */
export function transmit(
  inside: Quantity<"W/m²">,
  distance: Quantity<"m">,
  absorption: Quantity<"1/m">,
): Quantity<"W/m²"> {
  const entry = inUnit("W/m²", inside);
  const length = inUnit("m", distance);
  const coefficient = inUnit("1/m", absorption);
  if (entry < 0) throw RangeError("expected non-negative interior irradiance");
  if (length < 0) throw RangeError("expected non-negative interior distance");
  if (coefficient < 0) throw RangeError("expected non-negative absorption");
  return captureQuantity({
    unit: "W/m²",
    value: attenuate(entry, length * coefficient),
  });
}
