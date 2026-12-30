import { fraction, ratio } from "./binary.js";
import { inUnit, type Quantity } from "./description.js";
import { sampleStation, type StationPath } from "./path.js";
import { common } from "./planar.js";

export interface PitchLayout {
  readonly origin: Quantity<"m">;
  readonly pitch: Quantity<"m">;
  readonly end: "include" | "exclude";
}

export interface PitchSite<S> {
  readonly distance: Quantity<"m">;
  readonly sample: S;
}

/** Project the authored, equally spaced stations within the selected path. */
export function pitchSites<S>(
  path: StationPath<S>,
  { origin, pitch, end }: PitchLayout,
): Iterable<PitchSite<S>> {
  const start = inUnit("m", origin);
  const spacing = inUnit("m", pitch);
  const limit = inUnit("m", path.length);
  const sampler = path[sampleStation];
  if (!sampler) throw TypeError("expected a measured path");
  if (start < 0 || start > limit) throw RangeError("origin outside the path");
  if (spacing <= 0) throw RangeError("expected a positive pitch");
  if (end !== "include" && end !== "exclude")
    throw RangeError("expected a pitch endpoint policy");
  if (sampler.kind === "closed" && end === "include")
    throw RangeError("a closed rail excludes the lap endpoint");

  const [a, b] = fraction(start);
  const [c, d] = fraction(spacing);
  const [e, f] = fraction(limit);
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
