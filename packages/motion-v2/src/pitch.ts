import { compareRatios, fraction, ratio } from "./binary.js";
import { inUnit, type Quantity } from "./description.js";
import { sampleStation, type PathKind, type StationPath } from "./path.js";
import { common } from "./planar.js";

export interface PitchLayout<K extends PathKind = PathKind> {
  readonly origin: Quantity<"m">;
  readonly pitch: Quantity<"m">;
  readonly end: "exclude" | ("open" extends K ? "include" : never);
}

export interface PitchSite<S> {
  readonly distance: Quantity<"m">;
  readonly sample: S;
}

/** Project the authored, equally spaced stations within the selected path. */
export function pitchSites<S, K extends PathKind>(
  path: StationPath<S, K>,
  layout: PitchLayout<NoInfer<K>>,
): Iterable<PitchSite<S>> {
  const origin = fraction(inUnit("m", layout.origin));
  const spacing = inUnit("m", layout.pitch);
  const end = layout.end;
  const sampler = path[sampleStation];
  if (!sampler) throw TypeError("expected a measured path");
  if (origin[0] < 0n || compareRatios(origin, sampler.extent) > 0)
    throw RangeError("origin outside the path");
  if (spacing <= 0) throw RangeError("expected a positive pitch");
  if (end !== "include" && end !== "exclude")
    throw RangeError("expected a pitch endpoint policy");
  if (sampler.kind === "closed" && end === "include")
    throw RangeError("a closed rail excludes the lap endpoint");

  const [a, b] = origin;
  const [c, d] = fraction(spacing);
  const [e, f] = sampler.extent;
  const scale = common(common(b, d), f);
  const first = a * (scale / b);
  const increment = c * (scale / d);
  const last = e * (scale / f) - (end === "exclude" ? 1n : 0n);
  return Object.freeze({
    *[Symbol.iterator]() {
      for (let station = first; station <= last; station += increment) {
        // Select the span on the exact shared grid. The displayed distance
        // can round to a join or the seam after the position is selected.
        const sample = sampler.at([station, scale]);
        const distance = Object.freeze({
          unit: "m" as const,
          value: ratio(station, scale),
        });
        yield Object.freeze({ distance, sample });
      }
    },
  });
}
