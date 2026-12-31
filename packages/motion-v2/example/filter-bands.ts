import type { Quantity } from "@promptctl/candymotion";

export const clear = Symbol("Printed band");
export const amber = Symbol("Printed band");
export const blue = Symbol("Printed band");
export const bands = Object.freeze([clear, amber, blue] as const);
export type Band = (typeof bands)[number];
export type Rates = Readonly<Record<Band, number>>;
export interface BandRows {
  absorption(band: Band): Quantity<"1/m">;
}

function coefficient(value: number) {
  if (!Number.isFinite(value) || value < 0)
    throw RangeError("expected a finite nonnegative coefficient in 1/m");
  return value;
}
export function recordRows(values: Rates): BandRows {
  const copy = {
    [clear]: values[clear],
    [amber]: values[amber],
    [blue]: values[blue],
  };
  return { absorption: (band) => ({ unit: "1/m", value: copy[band] }) };
}
export function packedRows(order: readonly Band[], values: Rates): BandRows {
  const slots = new Map<Band, number>();
  const numbers = new Float64Array(order.length);
  for (let i = 0; i < numbers.length; i++) {
    const band = order[i];
    if (band === undefined || !bands.includes(band) || slots.has(band))
      throw RangeError("expected distinct packed bands");
    slots.set(band, i);
    // A typed array would silently store a missing null rate as clear glass.
    numbers[i] = coefficient(values[band]);
  }
  const row = { unit: "1/m" as const, value: 0 };
  return {
    absorption(band) {
      const i = slots.get(band);
      if (i === undefined) throw Error("missing packed band");
      const value = numbers[i];
      if (value === undefined) throw Error("missing packed coefficient");
      row.value = value;
      return row;
    },
  };
}
export type BandTable = Readonly<Record<Band, Quantity<"1/m">>>;
export function captureBands(source: BandRows): BandTable {
  function take(band: Band) {
    const { unit, value } = source.absorption(band);
    if (unit !== "1/m") throw RangeError("expected absorption in 1/m");
    return Object.freeze({ unit, value: coefficient(value) });
  }
  return Object.freeze({
    [clear]: take(clear),
    [amber]: take(amber),
    [blue]: take(blue),
  });
}
