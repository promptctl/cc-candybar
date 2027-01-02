import { captureQuantity, inUnit, type Point } from "./description.js";
import { Division, type DivisionSeam } from "./division.js";
import { capturePoint } from "./geometry.js";
import type { CohesiveLaw, physicalMaterials } from "./physical-material.js";
import { area, centroid, locate } from "./region.js";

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
      readonly interior?: number;
      readonly storedEnergyDensity?: CohesiveLaw["storedEnergyDensity"];
    };

// Resistance multipliers on potential boundaries. A ratio below one
// reduces both peak traction and the work needed to open the wall.
export const fracturePatterns = Object.freeze({
  aggregate: { kind: "granular", spacing: 0.58, primary: 0.61, chips: 0.22 },
  pane: { kind: "radial", rays: 32, spacing: 0.48, spoke: 0.082, ring: 0.6 },
  grain: {
    kind: "fibers",
    plies: [0],
    spacing: 0.125,
    grain: 0.12,
    splinters: 0.68,
  },
  crossPly: {
    kind: "fibers",
    plies: [-Math.PI / 4, Math.PI / 4],
    spacing: 0.38,
    grain: 0.27,
    splinters: 0.63,
  },
  ductile: { kind: "sheet", spacing: 0.55, seams: 0.95 },
  tempered: {
    kind: "sheet",
    spacing: 0.18,
    seams: 1.6,
    interior: 2,
    storedEnergyDensity: Object.freeze({ unit: "J/m³", value: 21000 }),
  },
} as const satisfies Record<string, BondPattern>);
for (const pattern of Object.values(fracturePatterns)) {
  if (pattern.kind === "fibers") Object.freeze(pattern.plies);
  Object.freeze(pattern);
}

// [LAW:composability] The same alloy can be formed into different stock.
// These are suggested preparations, separate from the physical constants.
export const materialPatterns = Object.freeze({
  stone: fracturePatterns.aggregate,
  glass: fracturePatterns.pane,
  aluminum: fracturePatterns.ductile,
  titanium: fracturePatterns.ductile,
  wood: fracturePatterns.grain,
  carbonFiber: fracturePatterns.crossPly,
} satisfies Record<keyof typeof physicalMaterials, BondPattern>);

function noise(x: number, y: number) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

/**
 * Re-sample the same stock where a generic cell layout would obscure long
 * radial or longitudinal boundaries. No joint is broken by this operation.
 * Keep the supplied division for stock without a single preferred axis.
 */
function alignFractureMesh<S extends symbol>(
  mesh: Division<S>,
  pattern: BondPattern,
  hit: Point<S>,
  angle: number,
) {
  const source = mesh.source;
  if (
    pattern.kind !== "radial" &&
    !(pattern.kind === "fibers" && pattern.plies.length === 1)
  )
    return mesh;
  const origin = pattern.kind === "radial" ? hit : centroid(source);
  const extent = source.contours
    .flat()
    .reduce(
      (r, p) => Math.max(r, Math.hypot(p.x - origin.x, p.y - origin.y)),
      0,
    );
  // Bound the search disc by the supplied mesh resolution even on a
  // long, thin strip. Its area alone can imply an arbitrarily small pitch.
  const pitch =
    Math.max(Math.sqrt(area(source)), extent / 2) /
    Math.sqrt(mesh.parts.length);
  const sites: Array<{ id: symbol; at: Point<S> }> = [];
  // [LAW:effects-at-boundaries] Author the seeds on a binary grid. The
  // exact partition can then retain its intersections through release
  // without propagating all the low bits of a trigonometric sample.
  const unit = 2 ** (Math.floor(Math.log2(pitch)) - 7);
  const grid = (n: number) => Math.round(n / unit) * unit;
  function place(x: number, y: number) {
    const at = {
      frame: source.representation,
      x: grid(origin.x + x),
      y: grid(origin.y + y),
    };
    if (locate(source, at) === "material") sites.push({ at, id: Symbol() });
  }
  const jitter = (i: number, j: number) => noise(i, j) - 0.5;
  if (pattern.kind === "radial") {
    const { rays } = pattern;
    if (rays > mesh.parts.length) return mesh;
    // Fewer sites at the point of contact let paths fork as the front
    // grows. Keep each angular offset coherent across successive rings so
    // the faces can form long, narrow shards. Small variations in radius
    // prevent adjacent sites from sharing a perfect circle.
    const step = pitch * 1.4;
    for (let j = 0; j * step < extent; j++) {
      const count =
        j === 0
          ? Math.round(rays * 0.77)
          : rays * (1 + Math.floor((j * 3) / rays));
      for (let i = 0; i < count; i++) {
        const turn =
          ((i + 0.5 + 0.67 * jitter(i + 3, 0) + 0.044 * jitter(i, j)) *
            2 *
            Math.PI) /
          count;
        const level =
          j === 0
            ? 0.58 + 0.032 * jitter(i, 1)
            : j +
              0.41 +
              0.06 * jitter(i, j + 1) +
              0.05 * Math.sin(4 * turn + j);
        const r = level * step;
        place(Math.cos(angle + turn) * r, Math.sin(angle + turn) * r);
      }
    }
  } else {
    // Stagger the ends of neighbouring fibers to avoid a continuous
    // weak line across the grain. A new strike must leave the grain fixed.
    const a = angle + pattern.plies[0];
    const c = Math.cos(a),
      s = Math.sin(a);
    const length = 2.35 * pitch,
      width = 0.875 * pitch;
    const columns = Math.ceil(extent / length),
      rows = Math.ceil(extent / width);
    for (let i = -columns; i <= columns; i++)
      for (let j = -rows; j < rows; j++) {
        const u = (i + 0.35 * jitter(i, j)) * length;
        const v = (j + 0.5 + 0.21 * jitter(j, i)) * width;
        place(c * u - s * v, s * u + c * v);
      }
  }
  return sites.length < 2
    ? mesh
    : (Division.sites(source, sites).division ?? mesh);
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
        if (pattern.kind === "sheet")
          return primary ? pattern.seams : (pattern.interior ?? 1);
        const chip =
          block(a, spacing * 0.48) !== block(b, spacing * 0.48) &&
          Math.hypot(a.x + b.x - 2 * hit.x, a.y + b.y - 2 * hit.y) <
            2 * spacing;
        return chip ? pattern.chips : primary ? pattern.primary : 1;
      };
    case "radial": {
      if (!Number.isSafeInteger(pattern.rays) || pattern.rays < 2)
        throw RangeError("expected at least two radial divisions");
      const c = Math.cos(angle),
        s = Math.sin(angle);
      // Measure the actual face against the radius. A tiny offset between
      // two centres should not turn a transverse bridge into a weak spoke.
      return (
        a: Location,
        b: Location,
        { start, end }: { start: Location; end: Location },
      ) => {
        const x = (start.x + end.x) / 2 - hit.x,
          y = (start.y + end.y) / 2 - hit.y;
        const dx = end.x - start.x,
          dy = end.y - start.y;
        const r = Math.hypot(x, y),
          theta = Math.atan2(y * c - x * s, x * c + y * s);
        if (Math.abs(x * dx + y * dy) > 0.68 * r * Math.hypot(dx, dy)) {
          const sector = Math.floor(0.375 * pattern.rays * theta);
          return pattern.spoke * (0.75 + 0.5 * noise(sector, 0));
        }
        const band = (p: Location) =>
          Math.floor(
            Math.hypot(p.x - hit.x, p.y - hit.y) / spacing +
              0.23 * Math.sin(5 * theta),
          );
        return r >= spacing / 2 &&
          band(a) !== band(b) &&
          Math.cos(4 * theta + Math.floor(r / spacing)) > -0.6
          ? pattern.ring
          : 1;
      };
    }
    case "fibers": {
      if (!pattern.plies.length || !pattern.plies.every(Number.isFinite))
        throw RangeError("expected finite ply angles");
      const axes = pattern.plies.map(
        (offset) =>
          [Math.cos(angle + offset), Math.sin(angle + offset)] as const,
      );
      return (
        a: Location,
        b: Location,
        { start, end }: { start: Location; end: Location },
      ) => {
        // Elongated cells need not have their centres perpendicular to
        // the shared edge. It is the crack face that cuts across fibers.
        const dx = end.x - start.x,
          dy = end.y - start.y;
        // Equal-thickness plies carry the opening in parallel. A split
        // along one ply still has to overcome the fibers crossing it.
        let resistance = 0;
        for (const [c, s] of axes) {
          const layer = (p: Location) =>
            Math.floor(
              (p.y * c - p.x * s) / spacing +
                0.09 * Math.sin(4 * (p.x * c + p.y * s)),
            );
          const offAxis = (dy * c - dx * s) ** 2 / (dx * dx + dy * dy);
          resistance +=
            layer(a) === layer(b)
              ? 1
              : pattern.grain + (pattern.splinters - pattern.grain) * offAxis;
        }
        return resistance / axes.length;
      };
    }
  }
}

function treatment(pattern: BondPattern, hit: Location, angle: number) {
  return {
    scale: boundaries(pattern, hit, angle),
    stored: pattern.kind === "sheet" ? pattern.storedEnergyDensity : undefined,
  };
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
  return assignWalls(mesh, material, treatment(pattern, hit, angle));
}

/** Align the sampling to the pattern and assign its resistance in the
 * same frame. Use prepareFracture to keep an authored mesh verbatim. */
export function prepareFractureSheet<S extends symbol>(
  reference: Division<S>,
  material: CohesiveLaw,
  pattern: BondPattern,
  impact: Point<NoInfer<S>>,
  angle = 0,
) {
  Division.require(reference);
  const hit = capturePoint(reference.source.representation, impact);
  const properties = treatment(pattern, hit, angle);
  const mesh = alignFractureMesh(reference, pattern, hit, angle);
  return Object.freeze({
    mesh,
    material: assignWalls(mesh, material, properties),
  });
}

function assignWalls<S extends symbol>(
  mesh: Division<S>,
  material: CohesiveLaw,
  properties: ReturnType<typeof treatment>,
) {
  const centres = new Map(mesh.parts.map((p) => [p.id, centroid(p.region)]));
  const strength = inUnit("Pa", material.strength),
    work = inUnit("J/m²", material.fractureEnergy);
  const stored = properties.stored ?? material.storedEnergyDensity;
  const base = {
    ...(stored && { storedEnergyDensity: captureQuantity(stored) }),
    modulus: captureQuantity(material.modulus),
    shearModulus: captureQuantity(material.shearModulus),
    ...(material.plasticOpening && {
      plasticOpening: captureQuantity(material.plasticOpening),
    }),
  };
  // A prepared sheet owns its assignments even if the author edits the inputs.
  const walls = new Map<symbol, CohesiveLaw>();
  for (const wall of mesh.seams) {
    const { key, a, b } = wall;
    const f = properties.scale(centres.get(a)!, centres.get(b)!, wall);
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
