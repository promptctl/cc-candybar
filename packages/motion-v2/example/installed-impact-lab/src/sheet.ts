import {
  partitionAtSites,
  propagateFracture,
  radialPulse,
  type CohesiveSheet,
  type Division,
} from "@promptctl/candymotion";
import { mark, pane, type stock, type XY } from "./geometry.js";

import { impactLab } from "./study.js";

type Sheet = CohesiveSheet<typeof stock>;

// An irregular lattice in material coordinates. Keep it identical between
// samples so a second strike can isolate a change of material or loading.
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

function law(strength: number, work: number, shear = 400000) {
  return {
    modulus: { unit: "Pa", value: 1000000 },
    shearModulus: { unit: "Pa", value: shear },
    strength: { unit: "Pa", value: strength },
    fractureEnergy: { unit: "J/m²", value: work },
  } as const;
}

// Illustrative properties. Crossing the fibres requires more work than
// opening along them. All samples have the same mass per unit area.
export const materials = {
  brittle: law(6500, 20),
  fibrous: ({ start, end }) => {
    const dx = end.x - start.x,
      dy = end.y - start.y;
    const across = (dy * dy) / (dx * dx + dy * dy);
    return law(4400 + 11000 * across, 11 + 100 * across, 260000);
  },
  tough: law(9000, 70),
} satisfies Record<string, Sheet["material"]>;

const stockProperties = {
  density: { unit: "kg/m³", value: 100 },
  thickness: { unit: "m", value: 0.01 },
} as const;

export const bounds = (portrait: boolean) =>
  portrait ? { x: 1.57, y: 2.44 } : { x: 2.44, y: 1.57 };
export const duration = 0.16;
export function mountedSample(
  fork: Parameters<typeof impactLab>[0],
  mesh: Division<typeof stock>,
  portrait = false,
) {
  const { density, thickness } = stockProperties;
  const lab = impactLab(fork, {
    region: mesh.source,
    surfaceDensity: density.value * thickness.value,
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

export function strike(
  mesh: Division<typeof stock>,
  at: XY,
  energy: number,
  material: keyof typeof materials,
) {
  return propagateFracture(
    mesh,
    {
      ...stockProperties,
      material: materials[material],
    },
    {
      energy: { unit: "J", value: energy },
      profile: radialPulse(mark(at.x, at.y), { unit: "m", value: 0.6 }),
      duration: { unit: "s", value: duration },
    },
  );
}
