import { Region, type Point } from "@promptctl/candymotion";

export const SHAPE_FRAME = Symbol("tumbler lab geometry");
export type ShapePoint = Point<typeof SHAPE_FRAME>;

export type PresetId = "tumbler" | "spinners" | "restitution" | "pachinko";

export interface PresetDescriptor {
  readonly id: PresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly hint: string;
  readonly defaultSpeed: number;
  readonly defaultRestitution: number;
  readonly defaultGravity: number;
  readonly usesMotor: boolean;
}

export const PRESETS: readonly PresetDescriptor[] = [
  {
    id: "tumbler",
    label: "Hexagonal Tumbler",
    shortLabel: "Hex Tumbler",
    hint: "Click inside to spawn · Drag to stir & swirl",
    defaultSpeed: 0.72,
    defaultRestitution: 0.36,
    defaultGravity: 9.8,
    usesMotor: true,
  },
  {
    id: "spinners",
    label: "Twin Spinners",
    shortLabel: "Twin Spinners",
    hint: "Click to drop into the paddles · Drag to stir",
    defaultSpeed: 1.45,
    defaultRestitution: 0.48,
    defaultGravity: 9.8,
    usesMotor: true,
  },
  {
    id: "restitution",
    label: "Restitution Gallery",
    shortLabel: "Restitution",
    hint: "Click any bay to drop · Drag to fling · e = 0.0 → 1.0",
    defaultSpeed: 0.72,
    defaultRestitution: 0.65,
    defaultGravity: 9.8,
    usesMotor: false,
  },
  {
    id: "pachinko",
    label: "Pachinko Cascade",
    shortLabel: "Pachinko",
    hint: "Click above pegs to drop · Drag to deflect",
    defaultSpeed: 1.35,
    defaultRestitution: 0.52,
    defaultGravity: 9.8,
    usesMotor: true,
  },
];

export function getPreset(id: PresetId): PresetDescriptor {
  return PRESETS.find((p) => p.id === id) ?? PRESETS[0]!;
}

export type FinishId =
  | "cyan-acrylic"
  | "amber-brass"
  | "emerald-prism"
  | "coral-ruby"
  | "obsidian-gold"
  | "violet-glass";

export interface BodyFinish {
  readonly id: FinishId;
  readonly fillTop: string;
  readonly fillBottom: string;
  readonly rim: string;
  readonly specular: string;
  readonly glow: string;
  readonly density: number;
  readonly friction: number;
}

export const FINISHES: readonly BodyFinish[] = [
  {
    id: "cyan-acrylic",
    fillTop: "#2b9bc4",
    fillBottom: "#10354e",
    rim: "#86e4ff",
    specular: "rgba(186, 243, 255, 0.55)",
    glow: "rgba(103, 216, 255, 0.72)",
    density: 1.65,
    friction: 0.34,
  },
  {
    id: "amber-brass",
    fillTop: "#d98d32",
    fillBottom: "#5c3310",
    rim: "#ffd08a",
    specular: "rgba(255, 229, 175, 0.58)",
    glow: "rgba(255, 180, 84, 0.75)",
    density: 2.8,
    friction: 0.42,
  },
  {
    id: "emerald-prism",
    fillTop: "#21a37b",
    fillBottom: "#0c3d32",
    rim: "#7bf4ca",
    specular: "rgba(175, 255, 228, 0.5)",
    glow: "rgba(74, 232, 178, 0.68)",
    density: 1.9,
    friction: 0.36,
  },
  {
    id: "coral-ruby",
    fillTop: "#cc4d6b",
    fillBottom: "#4c1528",
    rim: "#ff9eb6",
    specular: "rgba(255, 198, 214, 0.52)",
    glow: "rgba(255, 118, 152, 0.72)",
    density: 2.15,
    friction: 0.38,
  },
  {
    id: "obsidian-gold",
    fillTop: "#333f58",
    fillBottom: "#141925",
    rim: "#e8be75",
    specular: "rgba(255, 226, 170, 0.42)",
    glow: "rgba(244, 193, 108, 0.66)",
    density: 3.1,
    friction: 0.48,
  },
  {
    id: "violet-glass",
    fillTop: "#7c5ed6",
    fillBottom: "#2a1c59",
    rim: "#c8b5ff",
    specular: "rgba(220, 208, 255, 0.52)",
    glow: "rgba(167, 139, 250, 0.7)",
    density: 1.75,
    friction: 0.32,
  },
];

export type ShapeKind =
  | "disc"
  | "box"
  | "triangle"
  | "pentagon"
  | "hexagon"
  | "diamond";

export interface ShapeTemplate {
  readonly kind: ShapeKind;
  readonly region: Region<typeof SHAPE_FRAME>;
  readonly radius: number;
  readonly isDisc: boolean;
}

function pt(x: number, y: number): ShapePoint {
  // Snap to 1e-4 grid so exact rational Region geometry stays crisp and compact.
  return {
    frame: SHAPE_FRAME,
    x: Math.round(x * 10000) / 10000,
    y: Math.round(y * 10000) / 10000,
  };
}

export function regularPolygonRegion(
  sides: number,
  radius: number,
  rotationOffset = 0,
): Region<typeof SHAPE_FRAME> {
  const vertices: ShapePoint[] = [];
  for (let i = 0; i < sides; i++) {
    const angle = rotationOffset + (i * Math.PI * 2) / sides;
    vertices.push(pt(Math.cos(angle) * radius, Math.sin(angle) * radius));
  }
  return new Region(SHAPE_FRAME, [vertices]);
}

export function chamferedBoxRegion(
  halfW: number,
  halfH: number,
  chamfer: number,
): Region<typeof SHAPE_FRAME> {
  const c = Math.min(chamfer, halfW * 0.35, halfH * 0.35);
  return new Region(SHAPE_FRAME, [
    [
      pt(-halfW + c, -halfH),
      pt(halfW - c, -halfH),
      pt(halfW, -halfH + c),
      pt(halfW, halfH - c),
      pt(halfW - c, halfH),
      pt(-halfW + c, halfH),
      pt(-halfW, halfH - c),
      pt(-halfW, -halfH + c),
    ],
  ]);
}

export function diamondRegion(
  halfW: number,
  halfH: number,
): Region<typeof SHAPE_FRAME> {
  return new Region(SHAPE_FRAME, [
    [pt(0, -halfH), pt(halfW, 0), pt(0, halfH), pt(-halfW, 0)],
  ]);
}

export function createShapeTemplate(
  kind: ShapeKind,
  scale: number,
): ShapeTemplate {
  switch (kind) {
    case "disc":
      return {
        kind,
        region: regularPolygonRegion(14, 0.21 * scale, Math.PI / 14),
        radius: 0.21 * scale,
        isDisc: true,
      };
    case "box":
      return {
        kind,
        region: chamferedBoxRegion(0.21 * scale, 0.16 * scale, 0.04 * scale),
        radius: 0.24 * scale,
        isDisc: false,
      };
    case "triangle":
      return {
        kind,
        region: regularPolygonRegion(3, 0.25 * scale, Math.PI / 2),
        radius: 0.25 * scale,
        isDisc: false,
      };
    case "pentagon":
      return {
        kind,
        region: regularPolygonRegion(5, 0.22 * scale, Math.PI / 2),
        radius: 0.22 * scale,
        isDisc: false,
      };
    case "hexagon":
      return {
        kind,
        region: regularPolygonRegion(6, 0.22 * scale, 0),
        radius: 0.22 * scale,
        isDisc: false,
      };
    case "diamond":
      return {
        kind,
        region: diamondRegion(0.18 * scale, 0.26 * scale),
        radius: 0.25 * scale,
        isDisc: false,
      };
  }
}

/**
 * Hollow 6-sided machined tumbler drum with 6 symmetric inward lifter paddles.
 * Exact 6-fold rotational symmetry places its centroid at (0, 0).
 */
export function createHexDrumRegion(
  outerRadius: number,
  innerRadius: number,
  paddleDepth: number,
  paddleHalfWidth: number,
): Region<typeof SHAPE_FRAME> {
  const outer: ShapePoint[] = [];
  const inner: ShapePoint[] = [];

  for (let i = 0; i < 6; i++) {
    const a0 = (i * Math.PI) / 3;
    const a1 = ((i + 1) * Math.PI) / 3;
    outer.push(pt(Math.cos(a0) * outerRadius, Math.sin(a0) * outerRadius));

    // Inner hex edge from vertex i to vertex i+1, interrupted at midpoint by a
    // trapezoidal inward lifter vane that scoops and tumbles bodies smoothly.
    const x0 = Math.cos(a0) * innerRadius;
    const y0 = Math.sin(a0) * innerRadius;
    const x1 = Math.cos(a1) * innerRadius;
    const y1 = Math.sin(a1) * innerRadius;

    const mx = (x0 + x1) * 0.5;
    const my = (y0 + y1) * 0.5;
    const edgeLen = Math.hypot(x1 - x0, y1 - y0);
    const tx = (x1 - x0) / edgeLen;
    const ty = (y1 - y0) / edgeLen;
    // Inward normal pointing toward (0, 0).
    const nx = -mx / Math.hypot(mx, my);
    const ny = -my / Math.hypot(mx, my);

    const baseHalf = paddleHalfWidth;
    const tipHalf = paddleHalfWidth * 0.58;

    inner.push(pt(x0, y0));
    inner.push(pt(mx - tx * baseHalf, my - ty * baseHalf));
    inner.push(
      pt(
        mx - tx * tipHalf + nx * paddleDepth,
        my - ty * tipHalf + ny * paddleDepth,
      ),
    );
    inner.push(
      pt(
        mx + tx * tipHalf + nx * paddleDepth,
        my + ty * tipHalf + ny * paddleDepth,
      ),
    );
    inner.push(pt(mx + tx * baseHalf, my + ty * baseHalf));
  }

  return new Region(SHAPE_FRAME, [outer, inner]);
}

/**
 * Symmetric N-blade machined paddle wheel rotor (centroid strictly at (0, 0)).
 */
export function createPaddleWheelRegion(
  blades: number,
  hubRadius: number,
  bladeLength: number,
  baseHalfAngle: number,
  tipHalfWidth: number,
): Region<typeof SHAPE_FRAME> {
  const vertices: ShapePoint[] = [];
  const step = (Math.PI * 2) / blades;

  for (let i = 0; i < blades; i++) {
    const centerAngle = i * step;
    const cosA = Math.cos(centerAngle);
    const sinA = Math.sin(centerAngle);
    const px = -sinA;
    const py = cosA;

    const aLeft = centerAngle - baseHalfAngle;
    const aRight = centerAngle + baseHalfAngle;

    vertices.push(pt(Math.cos(aLeft) * hubRadius, Math.sin(aLeft) * hubRadius));
    vertices.push(
      pt(
        cosA * bladeLength - px * tipHalfWidth,
        sinA * bladeLength - py * tipHalfWidth,
      ),
    );
    vertices.push(
      pt(
        cosA * bladeLength + px * tipHalfWidth,
        sinA * bladeLength + py * tipHalfWidth,
      ),
    );
    vertices.push(
      pt(Math.cos(aRight) * hubRadius, Math.sin(aRight) * hubRadius),
    );
  }

  return new Region(SHAPE_FRAME, [vertices]);
}

export function createPegRegion(radius: number): Region<typeof SHAPE_FRAME> {
  return regularPolygonRegion(10, radius, 0);
}

/** Restitution calibration columns for the Restitution Gallery preset. */
export interface RestitutionColumnSpec {
  readonly index: number;
  readonly restitution: number;
  readonly centerX: number;
  readonly accent: string;
  readonly finishIndex: number;
}

export const RESTITUTION_VALUES: readonly number[] = [
  0.0, 0.2, 0.4, 0.6, 0.8, 1.0,
];

export const RESTITUTION_COLUMNS: readonly RestitutionColumnSpec[] =
  RESTITUTION_VALUES.map((restitution, index) => {
    const spacing = 1.18;
    const centerX = (index - (RESTITUTION_VALUES.length - 1) / 2) * spacing;
    const accents = [
      "#7b8ba3",
      "#5aa9d6",
      "#47d1b0",
      "#f2c15a",
      "#ff8a5b",
      "#ff5f87",
    ];
    return {
      index,
      restitution,
      centerX,
      accent: accents[index]!,
      finishIndex: index % FINISHES.length,
    };
  });
