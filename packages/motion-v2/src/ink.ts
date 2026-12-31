import { linearRGB, readLinearRGB, type LinearRGB } from "./colour.js";

// [LAW:one-type-per-behavior] Premultiplied channels already include opacity.
export interface StraightInk {
  readonly kind: "straight";
  readonly colour: LinearRGB;
  readonly opacity: number;
}

export interface PremultipliedInk {
  readonly kind: "premultiplied";
  readonly colour: LinearRGB;
  readonly opacity: number;
}

export type Ink = StraightInk | PremultipliedInk;

export interface InkSample {
  readonly ink: Ink;
  readonly coverage: number;
  readonly inside: boolean;
}

function fraction(value: number) {
  if (!Number.isFinite(value) || value < 0 || value > 1)
    throw RangeError("expected a fraction between zero and one");
  return value;
}

function captureColour(colour: LinearRGB) {
  const { r, g, b } = readLinearRGB(colour);
  return linearRGB(r, g, b);
}

export function straightInk(colour: LinearRGB, opacity: number): StraightInk {
  return Object.freeze({
    kind: "straight",
    colour: captureColour(colour),
    opacity: fraction(opacity),
  });
}

function premultipliedOpacity(
  colour: ReturnType<typeof readLinearRGB>,
  opacity: number,
) {
  const alpha = fraction(opacity);
  if (!alpha && (colour.r || colour.g || colour.b))
    throw RangeError("transparent premultiplied ink must have zero channels");
  return alpha;
}

export function premultipliedInk(
  colour: LinearRGB,
  opacity: number,
): PremultipliedInk {
  const captured = captureColour(colour);
  return Object.freeze({
    kind: "premultiplied",
    colour: captured,
    opacity: premultipliedOpacity(captured, opacity),
  });
}

// [LAW:parse-dont-validate] Convert each authored convention to one representation.
function contribution(ink: Ink, coverage: number) {
  const kind = ink.kind;
  if (kind !== "straight" && kind !== "premultiplied")
    throw TypeError("unknown ink convention");
  const colour = readLinearRGB(ink.colour);
  const opacity =
    kind === "straight"
      ? fraction(ink.opacity)
      : premultipliedOpacity(colour, ink.opacity);
  // Rounding the covered opacity first can erase a finite light contribution.
  const scale = kind === "straight" ? opacity : 1;
  return {
    r: colour.r * scale * coverage,
    g: colour.g * scale * coverage,
    b: colour.b * scale * coverage,
    opacity: coverage * opacity,
  };
}

/** Composite samples in back-to-front order. The result is premultiplied. */
export function compositeInk(
  ground: Ink,
  layers: Iterable<InkSample>,
): PremultipliedInk {
  let result = contribution(ground, 1);
  for (const layer of layers) {
    // [LAW:locality-or-seam] Clip and coverage belong to this sample alone.
    const inside = layer.inside;
    const coverage = fraction(layer.coverage);
    if (typeof inside !== "boolean") throw TypeError("expected a clip result");
    if (!inside || !coverage) continue;
    const front = contribution(layer.ink, coverage);
    const remaining = 1 - front.opacity;
    result = {
      r: front.r + remaining * result.r,
      g: front.g + remaining * result.g,
      b: front.b + remaining * result.b,
      opacity: front.opacity + remaining * result.opacity,
    };
  }
  return premultipliedInk(
    linearRGB(result.r, result.g, result.b),
    result.opacity,
  );
}
