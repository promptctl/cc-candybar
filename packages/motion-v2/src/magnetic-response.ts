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
