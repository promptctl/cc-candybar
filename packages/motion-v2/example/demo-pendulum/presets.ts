export type PresetId =
  | "multi-pendulum"
  | "suspension-bridge"
  | "ball-and-chain"
  | "double-pendulum";

export interface LengthControlSpec {
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly defaultValue: number;
  readonly format: (value: number) => string;
}

export interface PresetConfig {
  readonly id: PresetId;
  readonly label: string;
  readonly swatch: string;
  readonly hint: string;
  readonly lengthControl: LengthControlSpec;
}

// [LAW:one-source-of-truth] All preset metadata, UI labels, slider ranges,
// and stage hints derive from this single table.
export const PRESETS: readonly PresetConfig[] = [
  {
    id: "multi-pendulum",
    label: "Multi-Pendulum",
    swatch: "linear-gradient(135deg, #67d8ff, #f6b756)",
    hint: "Drag & fling any brass link or bob · Click empty space to drop a weighted sphere",
    lengthControl: {
      label: "Link Count",
      min: 3,
      max: 10,
      step: 1,
      defaultValue: 6,
      format: (v) => `${Math.round(v)} links`,
    },
  },
  {
    id: "suspension-bridge",
    label: "Suspension Bridge",
    swatch: "linear-gradient(135deg, #9fb0c8, #ffb454)",
    hint: "Click above the bridge to drop glowing spheres · Drag any plank or sphere directly",
    lengthControl: {
      label: "Bridge Planks",
      min: 6,
      max: 14,
      step: 1,
      defaultValue: 10,
      format: (v) => `${Math.round(v)} planks`,
    },
  },
  {
    id: "ball-and-chain",
    label: "Ball & Chain",
    swatch: "linear-gradient(135deg, #e0a34d, #8294ad)",
    hint: "Grab the wrecking bob to hoist & fling into the tower · Click empty space to drop weights",
    lengthControl: {
      label: "Chain Links",
      min: 4,
      max: 10,
      step: 1,
      defaultValue: 7,
      format: (v) => `${Math.round(v)} links`,
    },
  },
  {
    id: "double-pendulum",
    label: "Double Pendulum",
    swatch: "linear-gradient(135deg, #52e5ff, #ff6b6b)",
    hint: "Drag either bob to seed a new chaotic trajectory · Press Space for 0.25× slow motion",
    lengthControl: {
      label: "Arm Length",
      min: 0.7,
      max: 1.35,
      step: 0.05,
      defaultValue: 1.0,
      format: (v) => `${v.toFixed(2)}×`,
    },
  },
] as const;

export function getPresetConfig(id: PresetId): PresetConfig {
  const found = PRESETS.find((preset) => preset.id === id);
  return found ?? PRESETS[0]!;
}
