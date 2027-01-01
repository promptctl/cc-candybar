// [LAW:one-type-per-behavior] Every visual material preset is data on one
// uniform MaterialLook contract rather than bespoke renderer branches.

export type MaterialId = "obsidian" | "amber" | "slate" | "emerald";

export interface MaterialLook {
  readonly id: MaterialId;
  readonly label: string;
  readonly swatch: string;
  readonly density: number;
  readonly restitution: number;
  readonly friction: number;
  readonly spotlightTint: string;
  readonly faceTop: string;
  readonly faceMid: string;
  readonly faceBottom: string;
  readonly bevelFill: string;
  readonly rimStroke: string;
  readonly specularSheen: string;
  readonly internalVein: string;
  readonly seamGlow: string;
  readonly seamCore: string;
  readonly reflectionFill: string;
  readonly sparkCore: string;
  readonly sparkMid: string;
  readonly sparkTail: string;
  readonly laserBeam: string;
  readonly laserGlow: string;
  readonly grommetMetal: string;
}

export const MATERIALS: readonly MaterialLook[] = [
  {
    id: "obsidian",
    label: "Obsidian Glass",
    swatch: "linear-gradient(135deg, #273752, #0d1322 58%, #58d5f7)",
    density: 2.5,
    restitution: 0.3,
    friction: 0.42,
    spotlightTint: "rgba(96, 178, 255, 0.17)",
    faceTop: "rgba(38, 56, 86, 0.90)",
    faceMid: "rgba(17, 25, 42, 0.93)",
    faceBottom: "rgba(9, 14, 25, 0.96)",
    bevelFill: "rgba(94, 168, 224, 0.34)",
    rimStroke: "rgba(148, 222, 255, 0.62)",
    specularSheen: "rgba(205, 240, 255, 0.24)",
    internalVein: "rgba(120, 214, 255, 0.13)",
    seamGlow: "rgba(116, 232, 255, 0.95)",
    seamCore: "#eefcff",
    reflectionFill: "rgba(72, 148, 212, 0.16)",
    sparkCore: "#fff9e8",
    sparkMid: "#ffb84d",
    sparkTail: "#ff5c26",
    laserBeam: "#9cf2ff",
    laserGlow: "rgba(86, 224, 255, 0.85)",
    grommetMetal: "#b9c9de",
  },
  {
    id: "amber",
    label: "Warm Amber",
    swatch: "linear-gradient(135deg, #d9822b, #4a230a 60%, #ffe094)",
    density: 1.9,
    restitution: 0.28,
    friction: 0.48,
    spotlightTint: "rgba(255, 178, 86, 0.17)",
    faceTop: "rgba(176, 98, 28, 0.88)",
    faceMid: "rgba(104, 51, 14, 0.92)",
    faceBottom: "rgba(44, 20, 7, 0.96)",
    bevelFill: "rgba(255, 198, 108, 0.38)",
    rimStroke: "rgba(255, 216, 142, 0.68)",
    specularSheen: "rgba(255, 240, 204, 0.28)",
    internalVein: "rgba(255, 194, 92, 0.16)",
    seamGlow: "rgba(255, 196, 84, 0.95)",
    seamCore: "#fff8e0",
    reflectionFill: "rgba(224, 134, 48, 0.18)",
    sparkCore: "#fffdf0",
    sparkMid: "#ffd166",
    sparkTail: "#ff6b2b",
    laserBeam: "#ffe19c",
    laserGlow: "rgba(255, 184, 72, 0.85)",
    grommetMetal: "#e0c28f",
  },
  {
    id: "slate",
    label: "Brushed Slate",
    swatch: "linear-gradient(135deg, #566071, #1e242e 60%, #c6d0df)",
    density: 3.1,
    restitution: 0.2,
    friction: 0.64,
    spotlightTint: "rgba(196, 210, 232, 0.14)",
    faceTop: "rgba(66, 75, 89, 0.96)",
    faceMid: "rgba(41, 47, 58, 0.98)",
    faceBottom: "rgba(23, 27, 35, 0.99)",
    bevelFill: "rgba(176, 190, 210, 0.30)",
    rimStroke: "rgba(206, 216, 230, 0.50)",
    specularSheen: "rgba(230, 238, 250, 0.16)",
    internalVein: "rgba(196, 208, 224, 0.10)",
    seamGlow: "rgba(255, 174, 92, 0.92)",
    seamCore: "#fff6e5",
    reflectionFill: "rgba(140, 152, 172, 0.13)",
    sparkCore: "#ffffff",
    sparkMid: "#ffbe6b",
    sparkTail: "#f26430",
    laserBeam: "#ffcca3",
    laserGlow: "rgba(255, 146, 74, 0.85)",
    grommetMetal: "#d2dae6",
  },
  {
    id: "emerald",
    label: "Emerald Prism",
    swatch: "linear-gradient(135deg, #1d8a6e, #0a2d28 60%, #7ef7d4)",
    density: 2.6,
    restitution: 0.33,
    friction: 0.4,
    spotlightTint: "rgba(86, 236, 188, 0.16)",
    faceTop: "rgba(22, 108, 86, 0.88)",
    faceMid: "rgba(11, 56, 48, 0.92)",
    faceBottom: "rgba(6, 26, 25, 0.96)",
    bevelFill: "rgba(118, 245, 208, 0.34)",
    rimStroke: "rgba(144, 252, 220, 0.65)",
    specularSheen: "rgba(210, 255, 242, 0.25)",
    internalVein: "rgba(112, 244, 206, 0.16)",
    seamGlow: "rgba(116, 255, 212, 0.95)",
    seamCore: "#edfff9",
    reflectionFill: "rgba(64, 206, 164, 0.17)",
    sparkCore: "#f5fffb",
    sparkMid: "#7af5d0",
    sparkTail: "#ff9b42",
    laserBeam: "#9effe2",
    laserGlow: "rgba(88, 245, 198, 0.85)",
    grommetMetal: "#b4dfd2",
  },
];

const byId = new Map<MaterialId, MaterialLook>(
  MATERIALS.map((look) => [look.id, look]),
);

export function getMaterialLook(id: MaterialId): MaterialLook {
  return byId.get(id) ?? MATERIALS[0]!;
}
