import type { Interval } from "./description.js";
import type { Launch } from "./flight.js";
import type { GrainId } from "./grains.js";

const issued = Symbol.for("@promptctl/candymotion/stock-birth");
export const stockReading = Symbol.for("@promptctl/candymotion/flight-stock");

export interface StockRecipient {
  readonly identity: symbol;
  readonly kilograms: number;
}
export interface GrainStock<P extends symbol> {
  readonly recipient: StockRecipient;
  readonly admitted: (birth: StockBirth) => GrainId<P> | undefined;
}

export class StockBirth {
  readonly #issued = true;
  private get [issued]() {
    return this.#issued;
  }
  static require(birth: StockBirth) {
    if (!birth?.[issued]) throw RangeError("expected an issued stock birth");
    return birth;
  }

  constructor(
    readonly recipient: StockRecipient,
    readonly interval: Interval,
    readonly grain: Launch,
  ) {
    Object.freeze(grain.at);
    Object.freeze(grain.velocity);
    Object.freeze(grain);
    Object.freeze(this);
  }
}

export function captureStockBirth(birth: StockBirth): StockBirth {
  return StockBirth.require(birth);
}
