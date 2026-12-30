import { fraction, ratio } from "./binary.js";
import { inUnit, type Quantity } from "./description.js";

export function fixedMoment(moment: Quantity<"A·m²">) {
  const strength = inUnit("A·m²", moment);
  return (gradient: Quantity<"T/m">): Quantity<"N"> => {
    const value = strength * inUnit("T/m", gradient);
    if (!Number.isFinite(value))
      throw RangeError("unrepresentable magnetic force");
    return Object.freeze({ unit: "N", value });
  };
}

export function inducedMoment(susceptibility: Quantity<"A·m²/T">) {
  const response = inUnit("A·m²/T", susceptibility);
  return (flux: Quantity<"T">, gradient: Quantity<"T/m">): Quantity<"N"> => {
    const induction = inUnit("T", flux);
    const derivative = inUnit("T/m", gradient);
    if (response === 0 || induction === 0 || derivative === 0)
      return Object.freeze({ unit: "N", value: 0 });

    const moment = response * induction;
    let value = moment * derivative;
    const normal = 2 ** -1022;
    if (
      !Number.isFinite(moment) ||
      Math.abs(moment) < normal ||
      !Number.isFinite(value) ||
      Math.abs(value) < normal
    ) {
      // A rounded moment can be too large or small even when the force fits.
      const [r, rScale] = fraction(response);
      const [b, bScale] = fraction(induction);
      const [g, gScale] = fraction(derivative);
      value = ratio(r * b * g, rScale * bScale * gScale);
    }
    if (!Number.isFinite(value))
      throw RangeError("unrepresentable magnetic force");
    return Object.freeze({ unit: "N", value });
  };
}
