// [LAW:decomposition] Harmony chooses hues from the active palette. rich-js
// supplies every colour and its whole family (shades, muted and legible ink).
import {
  Oklch,
  HUE_LOCKED_ROOTS,
  resolveColorRef,
  type HarmonyHue,
  type Palette,
} from "@promptctl/rich-js";
import { memoPerPalette } from "./palette-memo.js";
import type { Lineage, RunLength, Variation } from "./decor.js";

export const FAN_SETTINGS = {
  harmonySpread: { min: 5, max: 90, step: 5, floor: 40 },
  harmonyCount: { min: 2, max: 7, step: 1, floor: 3 },
  harmonyRun: { min: 2, max: 8, step: 1, floor: 3 },
} as const;
export type FanSettings = Readonly<Record<keyof typeof FAN_SETTINGS, number>>;
export type RootHue = "primary" | "secondary" | "accent";
export type HarmonyPoint = `turn-${number}` | keyof typeof ARC;
type PaletteHue = RootHue | `${RootHue}-${HarmonyHue}`;

const ARC = {
  "arc-start": ["primary", "primary"],
  "arc-first-half": ["primary", "secondary"],
  "arc-middle": ["secondary", "secondary"],
  "arc-second-half": ["secondary", "accent"],
  "arc-end": ["accent", "accent"],
} as const satisfies Record<string, readonly [RootHue, RootHue]>;

const wrap = (degrees: number) => ((degrees % 360) + 360) % 360;
const distance = (a: number, b: number) => Math.abs(wrap(a - b + 180) - 180);
const ALERT_MARGIN = 20;
const ACHROMATIC = 1e-6;

// [LAW:one-source-of-truth] A rich-js two-endpoint fan can name every half
// degree of turn around a palette root. Use its short named roles where they exist.
function roleAt(root: RootHue, degrees: number): PaletteHue {
  const turn = wrap(degrees);
  switch (turn) {
    case 0:
      return root;
    case 150:
      return `${root}-split-1`;
    case 180:
      return `${root}-complement`;
    case 210:
      return `${root}-split-2`;
    default:
      return `${root}-fan-${2 * Math.abs(turn - 180)}-2-${turn < 180 ? 1 : 2}`;
  }
}

const roles = memoPerPalette<PaletteHue>();
const turnPoint = (degrees: number): HarmonyPoint => `turn-${degrees}`;

export function decorRole(
  palette: Palette,
  hue: RootHue | HarmonyPoint,
): PaletteHue {
  if (hue === "primary" || hue === "secondary" || hue === "accent") return hue;
  return roles(palette, hue, () => {
    const polar = (role: string) =>
      Oklch.fromRgba(resolveColorRef(palette, role));
    const arc = Object.hasOwn(ARC, hue)
      ? ARC[hue as keyof typeof ARC]
      : undefined;
    let root: RootHue = "primary";
    let degrees: number;
    if (arc) {
      const from = polar(arc[0]),
        to = polar(arc[1]);
      root = from.c < ACHROMATIC ? arc[1] : arc[0];
      degrees = from.mix(to, 0.5).h - polar(root).h;
    } else {
      degrees = Number(hue.slice("turn-".length));
    }
    const turn = Math.round(degrees * 2) / 2;
    if (polar(root).c < ACHROMATIC) return root;
    const alerts = [...HUE_LOCKED_ROOTS]
      .map(polar)
      .filter(({ c }) => c >= ACHROMATIC);
    // Search either side of the requested hue, nearest first. Measuring the
    // palette's answer accounts for gamut mapping and RGB quantization.
    for (let step = 0; step <= 360; step++) {
      for (const offset of step === 0 ? [0] : [step / 2, -step / 2]) {
        const role = roleAt(root, turn + offset);
        const actual = Oklch.fromRgba(resolveColorRef(palette, role));
        if (
          actual.c < ACHROMATIC ||
          alerts.every(({ h }) => distance(actual.h, h) >= ALERT_MARGIN)
        )
          return role;
      }
    }
    throw new Error(
      `Palette "${palette.name}" has no harmony hue outside its alert colours`,
    );
  });
}

// [LAW:one-type-per-behavior] A menu walks the same sequence as the bar,
// advancing one hue per disclosure depth. Both keep the active shade dial.
const scheme = (
  hues: Lineage,
  run: RunLength = FAN_SETTINGS.harmonyRun.floor,
): Variation => ({ hues, open: hues, run, keystones: [] });

function fanHues(spread: number, count: number): Lineage {
  const at = (i: number) => turnPoint((i - (count - 1) / 2) * spread);
  return [at(0), ...Array.from({ length: count - 1 }, (_, i) => at(i + 1))];
}

const analogous = scheme(
  fanHues(FAN_SETTINGS.harmonySpread.floor, FAN_SETTINGS.harmonyCount.floor),
);
const turns = (first: number, ...rest: number[]): Variation =>
  scheme([turnPoint(first), ...rest.map(turnPoint)]);
const goldenAngle = 180 * (3 - Math.sqrt(5));
export const HARMONY_SCHEMES = {
  "harmony-analogous": analogous,
  "harmony-split": turns(0, 150, 210),
  "harmony-triad": turns(0, 120, 240),
  "harmony-square": turns(0, 90, 180, 270),
  "harmony-golden": turns(
    0,
    goldenAngle,
    2 * goldenAngle,
    3 * goldenAngle,
    4 * goldenAngle,
  ),
  "harmony-arc": scheme([
    "arc-start",
    "arc-first-half",
    "arc-middle",
    "arc-second-half",
    "arc-end",
  ]),
  fan: { ...analogous, lightWithHue: true },
} as const;

// [LAW:no-shared-mutable-globals] One immutable variation per legal knob
// combination. Stable identity lets unchanged placements keep their drawing.
const fans = new Map<string, Variation>();
export function fanVariation({
  harmonySpread,
  harmonyCount,
  harmonyRun,
}: FanSettings): Variation {
  const key = `${harmonySpread}/${harmonyCount}/${harmonyRun}`;
  let fan = fans.get(key);
  if (fan === undefined) {
    // The settings boundary admitted the integer run in 2..8.
    fan = {
      ...scheme(fanHues(harmonySpread, harmonyCount), harmonyRun as RunLength),
      lightWithHue: true,
    };
    fans.set(key, fan);
  }
  return fan;
}
