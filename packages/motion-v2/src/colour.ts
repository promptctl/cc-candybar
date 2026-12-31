import { interpolate } from "./binary.js";
import type { Operation } from "./description.js";

// [LAW:types-are-the-program] Only linear samples can be mixed or encoded.
type ColourSpace = "srgb-linear" | "srgb";
export interface RGB<Space extends ColourSpace = ColourSpace> {
  readonly space: Space;
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export type LinearRGB = RGB<"srgb-linear">;

function finite(r: number, g: number, b: number) {
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b))
    throw RangeError("expected finite linear channels");
}

export function linearRGB(r: number, g: number, b: number): LinearRGB {
  finite(r, g, b);
  return Object.freeze({ space: "srgb-linear", r, g, b });
}

// [LAW:effects-at-boundaries] Capture a borrowed sample before advancing its provider.
export function readLinearRGB(sample: LinearRGB) {
  if (sample.space !== "srgb-linear") throw TypeError("expected linear sRGB");
  const { r, g, b } = sample;
  finite(r, g, b);
  return { r, g, b };
}

function capture(sample: LinearRGB) {
  const { r, g, b } = readLinearRGB(sample);
  return linearRGB(r, g, b);
}

export interface ColourStop {
  readonly at: number;
  readonly colour: LinearRGB;
}

/** Interpolate in linear light and hold the end colours outside their range. */
export function colourRamp(
  start: ColourStop,
  end: ColourStop,
): Operation<number, LinearRGB> {
  const low = start.at;
  const a = capture(start.colour);
  const high = end.at;
  const b = capture(end.colour);
  if (!Number.isFinite(low) || !Number.isFinite(high) || high <= low)
    throw RangeError("expected an increasing finite ramp");

  return (value) => {
    if (!Number.isFinite(value)) throw RangeError("expected a finite sample");
    if (value <= low) return a;
    if (value >= high) return b;
    const mix = interpolate(low, value, high);
    return linearRGB(mix(a.r, b.r), mix(a.g, b.g), mix(a.b, b.b));
  };
}

// CSS Color 4, extended sRGB transfer function for signed linear channels.
function encode(x: number) {
  const magnitude = Math.abs(x);
  if (magnitude === 1) return x;
  return magnitude <= 0.0031308
    ? 12.92 * x
    : Math.sign(x) * (1.055 * magnitude ** (1 / 2.4) - 0.055);
}

function srgb(sample: LinearRGB): RGB<"srgb"> {
  const { r, g, b } = readLinearRGB(sample);
  finite(r, g, b);
  return Object.freeze({
    space: "srgb",
    r: encode(r),
    g: encode(g),
    b: encode(b),
  });
}

const linear = Object.freeze({ space: "srgb-linear", convert: capture });
const encoded = Object.freeze({ space: "srgb", convert: srgb });

/** A built-in choice always has its declared output. A host name may be unavailable. */
export function colourTransform(space: typeof linear.space): typeof linear;
export function colourTransform(space: typeof encoded.space): typeof encoded;
export function colourTransform(
  space: string,
): typeof linear | typeof encoded | { readonly unavailable: string };
export function colourTransform(space: string) {
  if (space === linear.space) return linear;
  if (space === encoded.space) return encoded;
  return { unavailable: space };
}
