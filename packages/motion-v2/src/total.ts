import { scaledSum } from "./binary.js";

// Reduce each component in a reproducible order before touching velocity.
// Retain small residuals even when two large terms cancel.
export function total(terms: number[], divisor = 1, initial = 0) {
  let sum = 0,
    correction = 0;
  for (const term of terms.sort((a, b) => Math.abs(b) - Math.abs(a) || a - b)) {
    const next = sum + term;
    correction +=
      Math.abs(sum) >= Math.abs(term) ? sum - next + term : term - next + sum;
    sum = next;
  }
  const combined = sum + correction;
  const result = initial + combined / divisor;
  // Rounding the change separately can erase the remaining motion when
  // the impulse opposes the accepted velocity.
  const opposes =
    combined !== 0 && initial !== 0 && combined < 0 !== initial < 0;
  return Number.isFinite(result) && !opposes
    ? result
    : scaledSum(terms, divisor, initial);
}
