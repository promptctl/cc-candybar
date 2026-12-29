import type { Quantity } from "@promptctl/candymotion";

export const outward = { frame: "world", x: 1, y: 0 } as const;
export const amber = Symbol("amber jet");
export function breaks(pull: Quantity<"N">) {
  return pull.value > 10;
}
