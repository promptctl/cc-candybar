import { Region, centroid, type Point } from "@promptctl/candymotion";

export type PresetId = "pyramid" | "arch" | "card-house" | "twin-towers";

export type BlockRole =
  | "stone-light"
  | "stone-warm"
  | "stone-slate"
  | "capstone"
  | "voussoir-light"
  | "voussoir-warm"
  | "keystone"
  | "card-ivory"
  | "card-crimson"
  | "column"
  | "lintel"
  | "projectile-sphere"
  | "projectile-weight";

export interface BoxBlockBlueprint {
  readonly shape: "box";
  readonly halfWidth: number;
  readonly halfHeight: number;
}

export interface PlateBlockBlueprint {
  readonly shape: "plate";
  readonly region: Region<symbol>;
  readonly vertices: ReadonlyArray<{ readonly x: number; readonly y: number }>;
}

export interface BlockBlueprint {
  readonly label: string;
  readonly role: BlockRole;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly density: number;
  readonly frictionScale?: number;
  readonly geometry: BoxBlockBlueprint | PlateBlockBlueprint;
}

export interface PresetDescriptor {
  readonly id: PresetId;
  readonly name: string;
  readonly shortName: string;
  readonly subtitle: string;
  readonly defaultAim: { readonly x: number; readonly y: number };
  readonly launcherPos: { readonly x: number; readonly y: number };
  readonly build: () => readonly BlockBlueprint[];
}

export const FLOOR_HALF_WIDTH = 16;
export const FLOOR_HALF_HEIGHT = 0.5;
export const PROJECTILE_SPHERE_RADIUS = 0.34;
export const HEAVY_DROP_HALF_WIDTH = 0.58;
export const HEAVY_DROP_HALF_HEIGHT = 0.4;

const PLATE_SCALE = 1024;

// Quantize polygon coordinates to dyadic fractions (1/1024) so Region's exact
// rational arithmetic stays fast and clean across every convex polygon.
function dyadic(value: number): number {
  return Math.round(value * PLATE_SCALE) / PLATE_SCALE;
}

function makePolygonPlate(
  frameName: string,
  rawPoints: ReadonlyArray<{ readonly x: number; readonly y: number }>,
): {
  readonly region: Region<symbol>;
  readonly center: { readonly x: number; readonly y: number };
  readonly vertices: ReadonlyArray<{ readonly x: number; readonly y: number }>;
} {
  const frame = Symbol(frameName);
  const loop: Array<Point<typeof frame>> = rawPoints.map((pt) => ({
    frame,
    x: dyadic(pt.x),
    y: dyadic(pt.y),
  }));
  const region = new Region(frame, [loop]);
  const c = centroid(region);
  const vertices = region.contours[0]!.map((pt) => ({
    x: pt.x - c.x,
    y: pt.y - c.y,
  }));
  return {
    region,
    center: { x: c.x, y: c.y },
    vertices,
  };
}

/** Smooth 20-sided regular polygon region for the rolling brass/steel sphere. */
export function createProjectileSpherePlate(radius = PROJECTILE_SPHERE_RADIUS): {
  readonly region: Region<symbol>;
  readonly vertices: ReadonlyArray<{ readonly x: number; readonly y: number }>;
} {
  const sides = 20;
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < sides; i++) {
    const theta = (i / sides) * Math.PI * 2;
    pts.push({ x: Math.cos(theta) * radius, y: Math.sin(theta) * radius });
  }
  const built = makePolygonPlate("projectile-sphere", pts);
  return { region: built.region, vertices: built.vertices };
}

function buildStonePyramid(): readonly BlockBlueprint[] {
  const blocks: BlockBlueprint[] = [];
  const rows = 8;
  const halfWidth = 0.37;
  const halfHeight = 0.24;
  const blockH = halfHeight * 2;
  const pitchX = halfWidth * 2 + 0.032; // clean masonry joint gap

  for (let row = 0; row < rows; row++) {
    const count = rows - row;
    const rowWidth = (count - 1) * pitchX;
    const y = row * blockH + halfHeight;
    for (let col = 0; col < count; col++) {
      const x = -rowWidth * 0.5 + col * pitchX;
      const isCapstone = row === rows - 1;
      const role: BlockRole = isCapstone
        ? "capstone"
        : (row + col) % 3 === 0
          ? "stone-warm"
          : (row + col) % 3 === 1
            ? "stone-light"
            : "stone-slate";
      blocks.push({
        label: isCapstone ? "pyramid-capstone" : `pyramid-r${row}-c${col}`,
        role,
        x,
        y,
        angle: 0,
        density: isCapstone ? 2.8 : 2.35,
        geometry: {
          shape: "box",
          halfWidth,
          halfHeight,
        },
      });
    }
  }
  return blocks;
}

function buildRomanArch(): readonly BlockBlueprint[] {
  const blocks: BlockBlueprint[] = [];

  // Two 3-course ashlar stone piers supporting the semicircular arch ring.
  const pierCourses = 3;
  const pierCourseH = 0.6;
  const pierHalfH = pierCourseH * 0.5;
  const pierHalfW = 0.5; // 1.00m wide piers resist arch horizontal thrust
  const pierCenterX = 2.04; // inner face at 1.54, outer face at 2.54
  const springY = pierCourses * pierCourseH; // 1.80m

  for (const side of [-1, 1] as const) {
    const sideName = side < 0 ? "left" : "right";
    for (let course = 0; course < pierCourses; course++) {
      const y = course * pierCourseH + pierHalfH;
      blocks.push({
        label: `arch-pier-${sideName}-${course}`,
        role: course === 0 ? "stone-slate" : course % 2 === 1 ? "stone-light" : "stone-warm",
        x: side * pierCenterX,
        y,
        angle: 0,
        density: course === 0 ? 3.4 : 2.9,
        frictionScale: 1.15,
        geometry: {
          shape: "box",
          halfWidth: pierHalfW,
          halfHeight: pierHalfH,
        },
      });
    }
  }

  // 9 true trapezoidal voussoirs spanning 0..pi with a proud central keystone.
  const count = 9;
  const innerR = 1.58;
  const outerR = 2.24;
  const keystoneInnerR = 1.52;
  const keystoneOuterR = 2.42;
  const dTheta = Math.PI / count;
  // Tiny angular clearance avoids numerical overlap at exact shared corners
  // while letting every radial masonry joint lock tightly under gravity.
  const jointInset = 0.0022;

  for (let i = 0; i < count; i++) {
    const isKeystone = i === Math.floor(count / 2);
    const a0 = i * dTheta + (i === 0 ? 0 : jointInset);
    const a1 = (i + 1) * dTheta - (i === count - 1 ? 0 : jointInset);
    const rIn = isKeystone ? keystoneInnerR : innerR;
    const rOut = isKeystone ? keystoneOuterR : outerR;

    const pts = [
      { x: rIn * Math.cos(a0), y: springY + rIn * Math.sin(a0) },
      { x: rOut * Math.cos(a0), y: springY + rOut * Math.sin(a0) },
      { x: rOut * Math.cos(a1), y: springY + rOut * Math.sin(a1) },
      { x: rIn * Math.cos(a1), y: springY + rIn * Math.sin(a1) },
    ];
    const plate = makePolygonPlate(`voussoir-${i}`, pts);

    blocks.push({
      label: isKeystone ? "arch-keystone" : `arch-voussoir-${i}`,
      role: isKeystone
        ? "keystone"
        : i % 2 === 0
          ? "voussoir-light"
          : "voussoir-warm",
      x: plate.center.x,
      y: plate.center.y,
      angle: 0,
      density: isKeystone ? 2.55 : 2.35,
      frictionScale: 1.15,
      geometry: {
        shape: "plate",
        region: plate.region,
        vertices: plate.vertices,
      },
    });
  }

  return blocks;
}

function buildCardHouse(): readonly BlockBlueprint[] {
  const blocks: BlockBlueprint[] = [];
  const stories = 3;
  const cardHalfW = 0.028;
  const cardHalfH = 0.58;
  const tilt = 0.33; // ~18.9 deg from vertical -> stable friction threshold ~0.34
  const cosT = Math.cos(tilt);
  const sinT = Math.sin(tilt);

  const tiltedHalfY = cardHalfH * cosT + cardHalfW * sinT;
  const apexHalfSpanX = cardHalfH * sinT + cardHalfW * cosT + 0.004;
  const bayPitch = 1.18;
  const deckHalfW = bayPitch * 0.5 - 0.018;
  const deckHalfH = cardHalfW;

  let levelBaseY = 0;

  for (let story = 0; story < stories; story++) {
    const bays = stories - story;
    const startX = -((bays - 1) * bayPitch) * 0.5;
    const cardCenterY = levelBaseY + tiltedHalfY;

    for (let b = 0; b < bays; b++) {
      const bayCenterX = startX + b * bayPitch;
      // Left card leans right (-tilt), right card leans left (+tilt)
      blocks.push({
        label: `card-s${story}-b${b}-left`,
        role: (story + b) % 2 === 0 ? "card-ivory" : "card-crimson",
        x: bayCenterX - apexHalfSpanX,
        y: cardCenterY,
        angle: -tilt,
        density: 1.25,
        frictionScale: 1.15,
        geometry: {
          shape: "box",
          halfWidth: cardHalfW,
          halfHeight: cardHalfH,
        },
      });
      blocks.push({
        label: `card-s${story}-b${b}-right`,
        role: (story + b) % 2 === 0 ? "card-crimson" : "card-ivory",
        x: bayCenterX + apexHalfSpanX,
        y: cardCenterY,
        angle: tilt,
        density: 1.25,
        frictionScale: 1.15,
        geometry: {
          shape: "box",
          halfWidth: cardHalfW,
          halfHeight: cardHalfH,
        },
      });
    }

    const apexY = levelBaseY + tiltedHalfY * 2;
    if (bays > 1) {
      const deckY = apexY + deckHalfH + 0.002;
      for (let d = 0; d < bays - 1; d++) {
        const deckX = startX + (d + 0.5) * bayPitch;
        blocks.push({
          label: `card-s${story}-deck-${d}`,
          role: "card-ivory",
          x: deckX,
          y: deckY,
          angle: 0,
          density: 1.25,
          frictionScale: 1.15,
          geometry: {
            shape: "box",
            halfWidth: deckHalfW,
            halfHeight: deckHalfH,
          },
        });
      }
      levelBaseY = deckY + deckHalfH + 0.002;
    }
  }

  return blocks;
}

function buildTwinTowers(): readonly BlockBlueprint[] {
  const blocks: BlockBlueprint[] = [];
  const stories = 6;
  const colHalfW = 0.125;
  const colHalfH = 0.29;
  const colH = colHalfH * 2;
  const lintelHalfW = 0.62;
  const lintelHalfH = 0.09;
  const lintelH = lintelHalfH * 2;
  const colOffset = 0.42;
  const storyH = colH + lintelH;
  const towerCenters = [-1.42, 1.42] as const;

  for (let t = 0; t < towerCenters.length; t++) {
    const cx = towerCenters[t]!;
    for (let s = 0; s < stories; s++) {
      const baseY = s * storyH;
      const colY = baseY + colHalfH;
      const lintelY = baseY + colH + lintelHalfH;

      blocks.push({
        label: `tower-${t}-s${s}-col-l`,
        role: "column",
        x: cx - colOffset,
        y: colY,
        angle: 0,
        density: 2.4,
        geometry: {
          shape: "box",
          halfWidth: colHalfW,
          halfHeight: colHalfH,
        },
      });
      blocks.push({
        label: `tower-${t}-s${s}-col-r`,
        role: "column",
        x: cx + colOffset,
        y: colY,
        angle: 0,
        density: 2.4,
        geometry: {
          shape: "box",
          halfWidth: colHalfW,
          halfHeight: colHalfH,
        },
      });
      blocks.push({
        label: `tower-${t}-s${s}-lintel`,
        role: s % 2 === 0 ? "lintel" : "stone-warm",
        x: cx,
        y: lintelY,
        angle: 0,
        density: 2.15,
        geometry: {
          shape: "box",
          halfWidth: lintelHalfW,
          halfHeight: lintelHalfH,
        },
      });
    }

    // Architectural finial crown atop each tower
    const crownBaseY = stories * storyH;
    blocks.push({
      label: `tower-${t}-crown`,
      role: "capstone",
      x: cx,
      y: crownBaseY + 0.16,
      angle: 0,
      density: 2.2,
      geometry: {
        shape: "box",
        halfWidth: 0.34,
        halfHeight: 0.16,
      },
    });
  }

  return blocks;
}

export const PRESETS: readonly PresetDescriptor[] = [
  {
    id: "pyramid",
    name: "Stone Pyramid",
    shortName: "Stone Pyramid",
    subtitle: "8-row stepped masonry pyramid of 36 beveled blocks",
    defaultAim: { x: 0, y: 1.65 },
    launcherPos: { x: -4.75, y: 2.15 },
    build: buildStonePyramid,
  },
  {
    id: "arch",
    name: "Roman Arch",
    shortName: "Roman Arch",
    subtitle: "Self-supporting trapezoidal voussoirs locked by a keystone",
    defaultAim: { x: 0, y: 3.72 },
    launcherPos: { x: -4.75, y: 2.55 },
    build: buildRomanArch,
  },
  {
    id: "card-house",
    name: "Card House",
    shortName: "Card House",
    subtitle: "3-story A-frame card house balanced purely by static friction",
    defaultAim: { x: 0, y: 1.4 },
    launcherPos: { x: -4.35, y: 1.95 },
    build: buildCardHouse,
  },
  {
    id: "twin-towers",
    name: "Twin Towers",
    shortName: "Twin Towers",
    subtitle: "Two 6-story columned towers built for a side-smash chain collapse",
    defaultAim: { x: -1.42, y: 1.95 },
    launcherPos: { x: -4.75, y: 2.3 },
    build: buildTwinTowers,
  },
];

export function getPreset(id: PresetId): PresetDescriptor {
  return PRESETS.find((preset) => preset.id === id) ?? PRESETS[0]!;
}
