import { components, components3, ratio } from "./binary.js";
import type { Operation } from "./description.js";

// [LAW:types-are-the-program] Only linear samples can be mixed or encoded.
export interface RGB<Space extends "srgb-linear" | "srgb"> {
  readonly space: Space;
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export type LinearRGB = RGB<"srgb-linear">;

export function linearRGB(r: number, g: number, b: number): LinearRGB {
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b))
    throw RangeError("expected finite linear channels");
  return Object.freeze({ space: "srgb-linear", r, g, b });
}

function capture(sample: LinearRGB) {
  if (sample.space !== "srgb-linear") throw TypeError("expected linear sRGB");
  return linearRGB(sample.r, sample.g, sample.b);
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

  // Use the same weights for every channel. A finite interval can be wider
  // than Number.MAX_VALUE, and the two terms can have opposite signs.
  const red = components(a.r, b.r);
  const green = components(a.g, b.g);
  const blue = components(a.b, b.b);
  return (value) => {
    if (!Number.isFinite(value)) throw RangeError("expected a finite sample");
    if (value <= low) return a;
    if (value >= high) return b;
    const [lo, at, hi] = components3(low, value, high).vector;
    const mix = ([left, right, scale]: typeof red) =>
      ratio((hi - at) * left + (at - lo) * right, (hi - lo) * scale);
    return linearRGB(mix(red), mix(green), mix(blue));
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
  const { r, g, b } = capture(sample);
  return Object.freeze({
    space: "srgb",
    r: encode(r),
    g: encode(g),
    b: encode(b),
  });
}

/** Select the transform once per view. An unknown request has no fallback. */
export function colourTransform(space: string) {
  if (space === "srgb-linear") return { space, convert: capture } as const;
  if (space === "srgb") return { space, convert: srgb } as const;
  return { unavailable: space } as const;
}
