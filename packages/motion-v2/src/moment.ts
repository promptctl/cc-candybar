import { total } from "./total.js";
export interface Applied {
  readonly x: number;
  readonly y: number;
  readonly arm: { readonly x: number; readonly y: number };
}
// Dekker's product split. The operands are bounded by the native
// range, so splitting a double into two halves cannot overflow. Keep
// the low part until cancellation between all applied moments is over.
function product(terms: number[], a: number, b: number) {
  if (!a || !b) return;
  const value = a * b;
  const split = 2 ** 27 + 1;
  const ah = split * a - (split * a - a),
    al = a - ah;
  const bh = split * b - (split * b - b),
    bl = b - bh;
  const low = ah * bh - value + al * bh + ah * bl + al * bl;
  terms.push(value);
  if (low) terms.push(low);
}

// [LAW:single-enforcer] Sum before rounding, including cancellation
// within one impulse as well as across a batch of applied loads.
export function moment(parts: readonly Applied[], initial = 0) {
  const terms = initial ? [initial] : [];
  for (const { arm, x, y } of parts) {
    product(terms, arm.x, y);
    product(terms, -arm.y, x);
  }
  return total(terms);
}
