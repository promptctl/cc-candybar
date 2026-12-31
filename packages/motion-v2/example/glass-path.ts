import {
  orderAlong,
  transmit,
  type IncidentPath,
  type MaterialSpan,
  type Placement,
  type Point,
  type Quantity,
} from "@promptctl/candymotion";
import type { stencil } from "./stencil.js";
import { upstream } from "./shutter.js";

type Position = Point<"world">;
type Power = Quantity<"W/m²">;
interface Crossing {
  readonly caster: symbol;
  readonly entry: Position;
  readonly span: MaterialSpan<symbol>;
  readonly distance: Quantity<"m">;
}

export type Caster = (from: Position, to: Position) => readonly Crossing[];

// Bind an accepted placement. A caster can have its own drawing scale.
export function place<S extends symbol>(
  sheet: ReturnType<typeof stencil<S>>,
  { x, y, angle }: Placement,
): Caster {
  return (from, to) => {
    const hit = sheet({ x, y, angle }, from, to);
    return hit.spans.map((span) => {
      const value = span.length * hit.metresPerUnit;
      if (!(value > 0) || !Number.isFinite(value))
        throw RangeError("unrepresentable interior distance");
      return Object.freeze({
        caster: hit.caster,
        span,
        entry: Object.freeze(hit.world(span.start)),
        distance: Object.freeze({ unit: "m" as const, value }),
      });
    });
  };
}

// Another filter can occupy a hole between two crossings of a single pane.
export function crossings(
  ray: IncidentPath,
  at: Position,
  casters: Iterable<Caster>,
) {
  const from = upstream(ray, at);
  const order = orderAlong(from, at);
  const hits: Crossing[] = [];
  for (const cast of casters) for (const hit of cast(from, at)) hits.push(hit);
  return Object.freeze(hits.sort((a, b) => order(a.entry, b.entry)));
}

export type Medium =
  | { readonly kind: "opaque" }
  | { readonly kind: "glass"; readonly absorption: Quantity<"1/m"> };

const dark: Power = Object.freeze({ unit: "W/m²", value: 0 });

// Reuse the measured intervals across bands. The face receives the emerging
// beam and is free to choose its own projection and response.
export function passage(
  normal: Power,
  hits: readonly Crossing[],
  medium: (caster: symbol) => Medium,
) {
  let emerging = normal;
  const steps = hits.map((hit) => {
    const layer = medium(hit.caster);
    emerging =
      layer.kind === "opaque"
        ? dark
        : transmit(emerging, hit.distance, layer.absorption);
    return Object.freeze({ hit, emerging });
  });
  return Object.freeze({ emerging, steps: Object.freeze(steps) });
}
