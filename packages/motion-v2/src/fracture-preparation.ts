import type { Point } from "./description.js";
import type { Division, DivisionSeam } from "./division.js";
import { capturePoint } from "./geometry.js";
import type { CohesiveLaw } from "./propagation.js";
import { centroid } from "./region.js";

type Location = Readonly<{ x: number; y: number }>;
export type BondPattern =
  | {
      readonly kind: "granular";
      readonly spacing: number;
      readonly primary: number;
      readonly chips: number;
    }
  | {
      readonly kind: "radial";
      readonly rays: number;
      readonly spacing: number;
      readonly spoke: number;
      readonly ring: number;
    }
  | {
      readonly kind: "fibers";
      readonly plies: readonly [number, ...number[]];
      readonly spacing: number;
      readonly grain: number;
      readonly splinters: number;
    }
  | {
      readonly kind: "sheet";
      readonly spacing: number;
      readonly seams: number;
    };

// Resistance multipliers on potential boundaries. A ratio below one
// reduces both peak traction and the work needed to open the wall.
export const fracturePatterns = {
  aggregate: { kind: "granular", spacing: 0.58, primary: 0.52, chips: 0.36 },
  pane: { kind: "radial", rays: 11, spacing: 0.37, spoke: 0.48, ring: 0.71 },
  grain: {
    kind: "fibers",
    plies: [0],
    spacing: 0.24,
    grain: 0.32,
    splinters: 0.7,
  },
  crossPly: {
    kind: "fibers",
    plies: [-Math.PI / 4, Math.PI / 4],
    spacing: 0.38,
    grain: 0.46,
    splinters: 0.66,
  },
  ductile: { kind: "sheet", spacing: 0.55, seams: 0.72 },
} as const satisfies Record<string, BondPattern>;

function noise(x: number, y: number) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

// Jitter one seed per tile. Its nearest neighbours define the irregular
// coarse blocks without computing a second polygon partition.
function block({ x, y }: Location, spacing: number) {
  const u = x / spacing,
    v = y / spacing;
  let best = Infinity,
    label = "";
  for (let i = Math.floor(u) - 1; i <= Math.floor(u) + 1; i++)
    for (let j = Math.floor(v) - 1; j <= Math.floor(v) + 1; j++) {
      const d =
        (i + 0.2 + 0.6 * noise(i, j) - u) ** 2 +
        (j + 0.2 + 0.6 * noise(i + 47, j) - v) ** 2;
      if (d < best) {
        best = d;
        label = i + "," + j;
      }
    }
  return label;
}

function boundaries(pattern: BondPattern, hit: Location, angle: number) {
  const { spacing } = pattern;
  if (!Number.isFinite(spacing) || spacing <= 0 || !Number.isFinite(angle))
    throw RangeError("expected positive spacing and finite angle");
  switch (pattern.kind) {
    case "granular":
    case "sheet":
      return (a: Location, b: Location) => {
        const primary = block(a, spacing) !== block(b, spacing);
        if (pattern.kind === "sheet") return primary ? pattern.seams : 1;
        const chip =
          block(a, spacing * 0.48) !== block(b, spacing * 0.48) &&
          Math.hypot(a.x + b.x - 2 * hit.x, a.y + b.y - 2 * hit.y) <
            2 * spacing;
        return chip ? pattern.chips : primary ? pattern.primary : 1;
      };
    case "radial": {
      if (!Number.isSafeInteger(pattern.rays) || pattern.rays < 2)
        throw RangeError("expected at least two radial divisions");
      const sector = (p: Location) => {
        const x = p.x - hit.x,
          y = p.y - hit.y;
        const r = Math.hypot(x, y);
        const theta = Math.atan2(y, x) - angle;
        const phase =
          theta +
          0.065 * Math.sin(3 * theta + 2 * r) +
          0.033 * Math.sin(6 * theta - r);
        return {
          wedge:
            Math.floor((phase * pattern.rays) / (2 * Math.PI)) % pattern.rays,
          ring: Math.floor(r / spacing + 0.16 * Math.sin(5 * theta)),
          theta,
        };
      };
      return (a: Location, b: Location) => {
        const left = sector(a),
          right = sector(b);
        if ((left.wedge - right.wedge) % pattern.rays !== 0)
          return pattern.spoke;
        if (
          left.ring !== right.ring &&
          Math.cos(4 * left.theta + left.ring) > -0.56
        )
          return pattern.ring;
        return 1;
      };
    }
    case "fibers": {
      const axes = pattern.plies.map(
        (offset) =>
          [Math.cos(angle + offset), Math.sin(angle + offset)] as const,
      );
      return (a: Location, b: Location) => {
        let scale = 1;
        for (const [c, s] of axes) {
          const layer = (p: Location) =>
            Math.floor(
              (p.y * c - p.x * s) / spacing +
                0.09 * Math.sin(4 * (p.x * c + p.y * s)),
            );
          if (layer(a) === layer(b)) continue;
          const dx = b.x - a.x,
            dy = b.y - a.y;
          const offAxis = (dx * c + dy * s) ** 2 / (dx * dx + dy * dy);
          scale = Math.min(
            scale,
            pattern.grain + (pattern.splinters - pattern.grain) * offAxis,
          );
        }
        return scale;
      };
    }
  }
}

/** Tag boundaries by comparing the material on either side. Preparing a
 * weak path never opens it. A pulse still has to do the work of separation. */
export function prepareFracture<S extends symbol>(
  mesh: Division<S>,
  material: CohesiveLaw,
  pattern: BondPattern,
  impact: Point<NoInfer<S>>,
  angle = 0,
) {
  const hit = capturePoint(mesh.source.representation, impact);
  const centres = new Map(mesh.parts.map((p) => [p.id, centroid(p.region)]));
  const scale = boundaries(pattern, hit, angle);
  return (wall: DivisionSeam<S>): CohesiveLaw => {
    const a = centres.get(wall.a),
      b = centres.get(wall.b);
    if (!a || !b) throw RangeError("wall outside the prepared sheet");
    const f = scale(a, b);
    return {
      ...material,
      strength: { unit: "Pa", value: material.strength.value * f },
      fractureEnergy: {
        unit: "J/m²",
        value: material.fractureEnergy.value * f,
      },
    };
  };
}
