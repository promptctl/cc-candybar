import { components, rootRatio, squaredLength } from "./binary.js";
import { captureQuantity, type Quantity } from "./description.js";
import { projectIrradiance, sumIrradiance } from "./irradiance.js";
import { bearingCosine, readBearing, type Bearing } from "./source.js";

// For a lower index, the sign of c² + n² − 1 decides whether a ray
// refracts. Rounding the squares of .6 and .8 first loses the distinction.
function transmittedNormal(c: number, n: number) {
  const [x, y, scale] = components(c, n);
  const unit = scale * scale;
  const squared = squaredLength(x, y) - unit;
  return squared <= 0n ? 0 : rootRatio(squared, unit);
}

function unpolarized(c: number, n: number) {
  if (c <= 0 || n === 1) return 0;
  if (c === 1) return ((n - 1) / (n + 1)) ** 2;

  // Scale both normal components together so even the largest index
  // has a representable square in the Fresnel equations.
  const scale = Math.max(1, n);
  const contrast = ((n - 1) / scale) * ((n + 1) / scale);
  const a = c / scale;
  const b = n < 1 ? transmittedNormal(c, n) : Math.sqrt(a * a + contrast);
  if (b === 0) return 1;

  // Rationalize |a − b| / (a + b) to retain a nearly matched coating.
  const difference = Math.abs(contrast);
  const s = difference / (difference + 2 * Math.min(a, b) * (a + b));
  const normal = c * b;
  const tangent = ((1 - c) * (1 + c)) / scale;
  const p = s * ((normal - tangent) / (normal + tangent));
  return (s * s + p * p) / 2;
}

function requireIndex(value: number) {
  if (!Number.isFinite(value) || value <= 0)
    throw RangeError("expected a positive finite relative index");
}

/** Front-face irradiance and reflected power per unit spot area.
 * The relative index is the transmitted index divided by the incident index. */
export function reflectAt(
  beam: Quantity<"W/m²">,
  signedTowardSourceCosine: number,
  relativeIndex: number,
) {
  const incident = projectIrradiance(beam, signedTowardSourceCosine);
  requireIndex(relativeIndex);

  const reflectance = unpolarized(signedTowardSourceCosine, relativeIndex);
  return Object.freeze({
    incident,
    reflectance,
    reflected: captureQuantity({
      unit: "W/m²",
      value: incident.value * reflectance,
    }),
  });
}

/** One path after transmission, before projection onto the receiving face. */
export interface ReceivedBeam {
  readonly source: symbol;
  /** Parallel light has no finite aperture. */
  readonly aperture: symbol | undefined;
  readonly towardSource: Bearing;
  readonly normal: Quantity<"W/m²">;
}

/** One band at one material mark. Empty selection has no reading. */
export function reflectBand(
  face: Bearing,
  relativeIndex: number,
  beams: Iterable<ReceivedBeam>,
) {
  requireIndex(relativeIndex);
  const normal = readBearing(face);
  // The common case is a single point or parallel source. Keep the
  // aperture set only for sources that actually declare apertures.
  const selected = new Map<symbol, Set<symbol> | "parallel">();
  const contributions = [];
  for (const beam of beams) {
    const { source, aperture } = beam;
    if (
      typeof source !== "symbol" ||
      (aperture !== undefined && typeof aperture !== "symbol")
    )
      throw TypeError("expected a light path identity");
    const paths = selected.get(source);
    if (paths === "parallel" || (paths && aperture === undefined))
      throw RangeError("a parallel light has only one path");
    if (aperture === undefined) selected.set(source, "parallel");
    else if (!paths) selected.set(source, new Set([aperture]));
    else {
      if (paths.has(aperture)) throw RangeError("repeated light path");
      paths.add(aperture);
    }
    const towardSource = Object.freeze(readBearing(beam.towardSource));
    const entry = captureQuantity(beam.normal);
    const cosine = bearingCosine(normal, towardSource);
    contributions.push(
      Object.freeze({
        source,
        aperture,
        towardSource,
        normal: entry,
        cosine,
        ...reflectAt(entry, cosine, relativeIndex),
      }),
    );
  }
  if (!contributions.length) return;
  return Object.freeze({
    contributions: Object.freeze(contributions),
    reflected: sumIrradiance(contributions.map((c) => c.reflected)),
  });
}
