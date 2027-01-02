import { captureQuantity, inUnit, type Point } from "./description.js";
import { Division, type DivisionSeam } from "./division.js";
import { capturePoint } from "./geometry.js";
import type { CohesiveLaw } from "./physical-material.js";
import { centroid } from "./region.js";

type Location = Readonly<{ x: number; y: number }>;
/** Spacing in metres, ply directions in radians. Resistances multiply both
 * tensile strength and work of separation on the selected boundaries. */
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
export const fracturePatterns = Object.freeze({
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
} as const satisfies Record<string, BondPattern>);
for (const pattern of Object.values(fracturePatterns)) {
  if (pattern.kind === "fibers") Object.freeze(pattern.plies);
  Object.freeze(pattern);
}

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
  if (
    !Number.isSafeInteger(Math.floor(u)) ||
    !Number.isSafeInteger(Math.floor(v))
  )
    throw RangeError("unrepresentable block index");
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 1; dy++) {
      const i = Math.floor(u) + dx,
        j = Math.floor(v) + dy;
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
          ring: Math.max(
            0,
            Math.floor(r / spacing + 0.16 * Math.sin(5 * theta)),
          ),
        };
      };
      return (a: Location, b: Location) => {
        const left = sector(a),
          right = sector(b);
        if ((left.wedge - right.wedge) % pattern.rays !== 0)
          return pattern.spoke;
        if (
          left.ring !== right.ring &&
          Math.cos(
            4 *
              (Math.atan2(a.y + b.y - 2 * hit.y, a.x + b.x - 2 * hit.x) -
                angle) +
              Math.min(left.ring, right.ring),
          ) > -0.56
        )
          return pattern.ring;
        return 1;
      };
    }
    case "fibers": {
      if (!pattern.plies.length || !pattern.plies.every(Number.isFinite))
        throw RangeError("expected finite ply angles");
      const axes = pattern.plies.map(
        (offset) =>
          [Math.cos(angle + offset), Math.sin(angle + offset)] as const,
      );
      return (a: Location, b: Location) => {
        let scale = Infinity;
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
        return scale === Infinity ? 1 : scale;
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
  Division.require(mesh);
  const hit = capturePoint(mesh.source.representation, impact);
  const centres = new Map(mesh.parts.map((p) => [p.id, centroid(p.region)]));
  const scale = boundaries(pattern, hit, angle);
  const strength = inUnit("Pa", material.strength),
    work = inUnit("J/m²", material.fractureEnergy);
  const base = {
    modulus: captureQuantity(material.modulus),
    shearModulus: captureQuantity(material.shearModulus),
    ...(material.plasticOpening && {
      plasticOpening: captureQuantity(material.plasticOpening),
    }),
  };
  // A prepared sheet owns its assignments even if the author edits the inputs.
  const walls = new Map<symbol, CohesiveLaw>();
  for (const { key, a, b } of mesh.seams) {
    const f = scale(centres.get(a)!, centres.get(b)!);
    if (!Number.isFinite(f) || f <= 0)
      throw RangeError("expected positive wall resistance");
    walls.set(
      key,
      Object.freeze({
        ...base,
        strength: captureQuantity({ unit: "Pa", value: strength * f }),
        fractureEnergy: captureQuantity({ unit: "J/m²", value: work * f }),
      }),
    );
  }
  return ({ key }: DivisionSeam<S>) => {
    const law = walls.get(key);
    if (!law) throw RangeError("wall outside the prepared sheet");
    return law;
  };
}
