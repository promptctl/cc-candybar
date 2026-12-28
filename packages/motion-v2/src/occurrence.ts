import type { Identity } from "./access.js";
import type { Tick } from "./description.js";
import type { Scalar } from "./values.js";

export interface Emission {
  readonly origin: Identity<symbol>;
  readonly payload: Scalar;
}
export interface Occurrence extends Emission {
  readonly id: symbol;
  readonly tick: Tick;
  readonly revision: number;
}
