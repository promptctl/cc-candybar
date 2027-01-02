import {
  addRatios,
  fraction,
  product,
  subtractRatios,
  type Ratio,
} from "./binary.js";

// [LAW:one-source-of-truth] Rationalize d - rest so a small deformation
// survives even when the rounded length equals the rest length.
export function stretch(squaredLength: Ratio, length: Ratio, rest: Ratio) {
  const delta = subtractRatios(squaredLength, product(rest, rest));
  const [sum, scale] = addRatios(length, rest);
  return product(delta, [scale, sum]);
}

export function elasticForce(
  extension: Ratio,
  speed: Ratio,
  stiffness: number,
  damping: number,
) {
  return addRatios(
    product(extension, fraction(stiffness)),
    product(speed, fraction(damping)),
  );
}
