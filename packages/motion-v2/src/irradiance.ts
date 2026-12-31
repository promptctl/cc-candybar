import { captureQuantity, inUnit, type Quantity } from "./description.js";
import { total } from "./total.js";

export function irradiance(beam: Quantity<"W/m²">) {
  const value = inUnit("W/m²", beam);
  if (value < 0) throw RangeError("expected non-negative irradiance");
  return value;
}

/** Combine contributions measured at the same surface in one band. */
export function sumIrradiance(
  contributions: Iterable<Quantity<"W/m²">>,
): Quantity<"W/m²"> {
  const terms: number[] = [];
  for (const contribution of contributions)
    terms.push(irradiance(contribution));
  const value = total(terms);
  if (!Number.isFinite(value)) throw RangeError("unrepresentable irradiance");
  return captureQuantity({ unit: "W/m²", value });
}

/** Power per unit area on a front face, before any material response. */
export function projectIrradiance(
  beam: Quantity<"W/m²">,
  signedTowardSourceCosine: number,
): Quantity<"W/m²"> {
  const intensity = irradiance(beam);
  const cosine = signedTowardSourceCosine;
  if (!Number.isFinite(cosine) || Math.abs(cosine) > 1)
    throw RangeError("expected a cosine between -1 and 1");
  return captureQuantity({
    unit: "W/m²",
    value: cosine > 0 ? intensity * cosine : 0,
  });
}
