import {
  partitionAtSites,
  propagateFracture,
  radialPulse,
  prepareFractureSheet,
  physicalMaterials,
  materialPatterns,
  fracturePatterns,
  surfaceDensity,
  type BondPattern,
  type Division,
} from "@promptctl/candymotion";
import { asMark, mark, pane, type stock, type XY } from "./geometry.js";

import { impactLab } from "./study.js";

// Reference mesh for the same stock and resolution across the comparison.
export function specimen() {
  let seed = 1;
  const rows = 14;
  function coordinate(i: number) {
    seed = (seed * 16807) % 2147483647;
    const fraction = ((seed % 76) + 12) / 100;
    return Math.round(((i + fraction) * 2048) / rows) / 1024;
  }
  const sites = Array.from({ length: 2 * rows * rows }, (_, i) => ({
    id: Symbol(),
    at: mark(
      coordinate(i % (2 * rows)),
      coordinate(Math.floor(i / (2 * rows))),
    ),
  }));
  return partitionAtSites(pane(), sites).division!;
}

export type Stock = keyof typeof physicalMaterials;
function sample(
  label: string,
  stock: Stock,
  pattern: BondPattern = materialPatterns[stock],
) {
  return { label, stock, pattern };
}

export const samples = {
  glass: sample("Annealed glass", "glass"),
  temperedGlass: sample("Tempered glass", "glass", fracturePatterns.tempered),
  aluminum: sample("Aluminum", "aluminum"),
  titanium: sample("Titanium", "titanium"),
  wood: sample("Wood", "wood"),
  carbonFiber: sample("Carbon fiber", "carbonFiber"),
  stone: sample("Stone", "stone"),
} as const;
export type Sample = keyof typeof samples;
const thickness = { unit: "m", value: 0.0004 } as const;
export const bounds = (portrait: boolean) =>
  portrait ? { x: 1.57, y: 2.44 } : { x: 2.44, y: 1.57 };
export const duration = 0.05;
export function mountedSample(
  fork: Parameters<typeof impactLab>[0],
  mesh: Division<typeof stock>,
  sample: Sample,
  portrait = false,
) {
  const lab = impactLab(fork, {
    region: mesh.source,
    surfaceDensity: surfaceDensity(
      physicalMaterials[samples[sample].stock],
      thickness,
    ),
    position: { x: 0, y: 0 },
    enclosure: bounds(portrait),
    angle: portrait ? Math.PI / 2 : 0,
  });
  // Multiple grains can be born on the same fracture edge.
  lab.configure({
    ...lab.snapshot().settings,
    cohesion: false,
    collisions: false,
  });
  lab.release();
  return lab;
}

export interface Preparation {
  readonly grain?: number;
  readonly scale?: number;
  readonly pattern?: BondPattern;
}

export function grainAngle(pattern: BondPattern, grain = 0) {
  return pattern.kind === "fibers" ? grain : 0;
}

export function strike(
  mesh: Division<typeof stock>,
  at: XY,
  energy: number,
  sample: Sample,
  { grain, scale = 1, pattern = samples[sample].pattern }: Preparation = {},
) {
  const material = physicalMaterials[samples[sample].stock];
  const hit = asMark(at);
  const sheet = prepareFractureSheet(
    mesh,
    material,
    { ...pattern, spacing: pattern.spacing * scale },
    hit,
    grainAngle(pattern, grain),
  );
  return propagateFracture(
    sheet.mesh,
    { thickness, density: material.density, material: sheet.material },
    {
      energy: { unit: "J", value: energy },
      profile: radialPulse(hit, { unit: "m", value: 0.36 }),
      duration: { unit: "s", value: duration },
    },
  );
}
