import {
  orderAlong,
  captureIncidentLight,
  transmit,
  type IncidentPath,
  type IncidentLight,
  type MaterialSpan,
  type Placement,
  type Point,
  type Quantity,
} from "@promptctl/candymotion";
import { bands, type Band, type BandTable } from "./filter-bands.js";
import type { stencil } from "./stencil.js";
import { upstream } from "./shutter.js";

type Position = Point<"world">;
type Power = Quantity<"W/m²">;
type Medium = "opaque" | BandTable;
interface Crossing {
  readonly medium: Medium;
  readonly caster: symbol;
  readonly entry: Position;
  readonly span: MaterialSpan<symbol>;
  readonly distance: Quantity<"m">;
}

export type Caster = (
  from: Position,
  to: Position,
) => { readonly caster: symbol; readonly hits: readonly Crossing[] };

// Bind an accepted placement. A caster can have its own drawing scale.
export function place<S extends symbol>(
  sheet: ReturnType<typeof stencil<S>>,
  { x, y, angle }: Placement,
  medium: Medium,
): Caster {
  return (from, to) => {
    const hit = sheet({ x, y, angle }, from, to);
    const hits = hit.spans.map((span) => {
      const value = span.length * hit.metresPerUnit;
      if (!(value > 0) || !Number.isFinite(value))
        throw RangeError("unrepresentable interior distance");
      return Object.freeze({
        caster: hit.caster,
        medium,
        span,
        entry: Object.freeze(hit.world(span.start)),
        distance: Object.freeze({ unit: "m" as const, value }),
      });
    });
    return { caster: hit.caster, hits };
  };
}

// Another filter can occupy a hole between two crossings of a single pane.
function crossings(ray: IncidentPath, at: Position, casters: Iterable<Caster>) {
  const from = upstream(ray, at);
  const order = orderAlong(from, at);
  const hits: Crossing[] = [];
  const seen = new Set<symbol>();
  for (const cast of casters) {
    const layer = cast(from, at);
    if (seen.has(layer.caster)) throw RangeError("duplicate caster");
    seen.add(layer.caster);
    for (const hit of layer.hits) hits.push(hit);
  }
  return Object.freeze(hits.sort((a, b) => order(a.entry, b.entry)));
}

const dark: Power = Object.freeze({ unit: "W/m²", value: 0 });

// Reuse the measured intervals across bands. The face receives the emerging
// beam and is free to choose its own projection and response.
function passage(normal: Power, hits: readonly Crossing[], band: Band) {
  let emerging = normal;
  const steps = hits.map((hit) => {
    emerging =
      hit.medium === "opaque"
        ? dark
        : transmit(emerging, hit.distance, hit.medium[band]);
    return Object.freeze({ hit, emerging });
  });
  return Object.freeze({ band, emerging, steps: Object.freeze(steps) });
}

// Each aperture samples the same placed casters from its own origin.
export function throughGlass(
  sample: IncidentLight,
  casters: readonly Caster[],
) {
  const light = captureIncidentLight(sample);
  return Object.freeze(
    light.paths.map((path) => {
      const hits = crossings(path, light.at, casters);
      const readings = bands.map((band) => passage(path.normal, hits, band));
      return Object.freeze({
        source: light.source,
        at: light.at,
        when: light.when,
        path,
        hits,
        bands: Object.freeze(readings),
      });
    }),
  );
}
