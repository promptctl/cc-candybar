// [LAW:decomposition] Harmony chooses hues from the active palette. rich-js
// supplies every colour and its whole family (shades, muted and legible ink).
import {
  ColorDepth,
  compositedColor,
  Oklch,
  HUE_LOCKED_ROOTS,
  resolveColorRef,
  type ColorRgba,
  type HarmonyHue,
  type Palette,
} from "@promptctl/rich-js";
import { memoPerPalette } from "./palette-memo.js";
import type { Lineage, RoleShade, RunLength, Variation } from "./decor.js";

import { FAN_SETTINGS, type FanSettings } from "./harmony-settings.js";

export type RootHue = "primary" | "secondary" | "accent";
// A scheme's point: a turn of primary round the hue wheel, or a place on the
// theme's own primary → secondary → accent arc.
type SchemePoint = `turn-${number}` | keyof typeof ARC;
// One spoke of the fan the knobs lay over a point: spread, count, spoke index.
export type HarmonyPoint = `${SchemePoint}/fan-${number}-${number}-${number}`;
type Suffix = "" | `-${Exclude<RoleShade, "base">}`;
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

interface Sample {
  readonly role: PaletteHue;
  readonly hex: string;
  readonly hue: number | undefined;
  readonly turn: number;
  readonly clearance: number;
}

const polar = (colour: ColorRgba) => {
  const { c, h } = Oklch.fromRgba(colour);
  return { hex: colour.hex, hue: c < ACHROMATIC ? undefined : h };
};

function clearance(
  colour: ReturnType<typeof polar>,
  alerts: ReadonlyArray<ReturnType<typeof polar>>,
) {
  let margin = Infinity;
  for (const alert of alerts) {
    if (colour.hex === alert.hex) return -1;
    if (colour.hue !== undefined && alert.hue !== undefined)
      margin = Math.min(margin, distance(colour.hue, alert.hue));
  }
  return margin;
}

type Wheel = (turn: number) => Sample;
const wheels = memoPerPalette<Wheel>();
// [LAW:one-source-of-truth] Measure the rich-js rung and the alert the writer
// actually emits. Return the palette role so the writer still owns rounding.
function wheel(
  p: Palette,
  root: RootHue,
  depth: ColorDepth,
  suffix: Suffix,
): Wheel {
  return wheels(p, `${root}|${depth}|${suffix}`, () => {
    const alerts = [...HUE_LOCKED_ROOTS].map((key) => resolveColorRef(p, key));
    const drawn = alerts.map((c) => polar(compositedColor(c, depth)));
    const samples = new Map<number, Sample>();
    return (degrees) => {
      const turn = wrap(Math.round(2 * degrees) / 2);
      const hit = samples.get(turn);
      if (hit) return hit;
      const role = roleAt(root, turn);
      const ink = polar(
        compositedColor(resolveColorRef(p, role + suffix), depth),
      );
      const sample = {
        role,
        turn,
        ...ink,
        clearance: clearance(ink, drawn),
      };
      samples.set(turn, sample);
      return sample;
    };
  });
}

function* offsets(limit: number) {
  yield 0;
  for (let half = 1; half <= limit * 2; half++) {
    yield half / 2;
    if (half !== 360) yield -half / 2;
  }
}
function closest(at: Wheel, turn: number): Sample {
  let best = at(turn);
  for (const offset of offsets(180)) {
    const sample = at(turn + offset);
    if (sample.clearance >= ALERT_MARGIN) return sample;
    if (sample.clearance > best.clearance) best = sample;
  }
  return best;
}

const fanSamples = memoPerPalette<readonly Sample[]>();
const spoke = (i: number, count: number, spread: number) =>
  (i - (count - 1) / 2) * spread;
// [LAW:one-type-per-behavior] Every harmony hue is a spoke of a fan round a
// centre on one root's wheel; a scheme's plain point is a fan of one spoke.
interface Fan {
  readonly root: RootHue;
  readonly centre: number;
  readonly spread: number;
  readonly count: number;
}
function fitFan(
  p: Palette,
  fan: Fan,
  depth: ColorDepth,
  suffix: Suffix,
): readonly Sample[] {
  const { root, centre, spread, count } = fan;
  const key = `${root}/${centre}/${spread}/${count}/${depth}/${suffix}`;
  return fanSamples(p, key, () => {
    const at = wheel(p, root, depth, suffix);
    const turns =
      depth === ColorDepth.TRUECOLOR && suffix === ""
        ? Array.from({ length: count }, (_, i) =>
            wrap(centre + spoke(i, count, spread)),
          )
        : fitFan(p, fan, ColorDepth.TRUECOLOR, "").map((s) => s.turn);
    const unique = [...new Set(turns)].sort((a, b) => a - b);
    // Cut the circle in the largest empty arc. Exactly coincident spokes
    // in a fan spanning a full turn are the same hue by construction.
    const gaps = unique.map((t, i) =>
      wrap(unique[(i + 1) % unique.length]! - t),
    );
    const gap = gaps.indexOf(Math.max(...gaps));
    const cut = wrap(unique[gap]! + gaps[gap]! / 2);
    const order = unique.sort((a, b) => wrap(a - cut) - wrap(b - cut));
    const origin = Oklch.fromRgba(p.get(root)).h;
    const position = (s: Sample) =>
      wrap((s.hue === undefined ? s.turn : s.hue - origin) - cut);
    // Prefer the original spacing. A common correction of up to one alert
    // margin retains the fan's angles without moving it across the palette.
    for (const offset of offsets(ALERT_MARGIN)) {
      const samples = order.map((t) => at(t + offset));
      if (
        new Set(samples.map((s) => s.hex)).size === order.length &&
        samples.every(
          (s, i) =>
            s.clearance >= ALERT_MARGIN &&
            (i === 0 || position(s) > position(samples[i - 1]!)),
        )
      ) {
        return turns.map((t) => samples[order.indexOf(t)]!);
      }
    }
    // The terminal may collapse several spokes onto one slot. Fit the
    // displayed colours in angular order, reserving a slot for each remaining
    // spoke while there are enough, and using every safe slot when there aren't.
    const slots = new Map<string, Sample>();
    for (const t of order) {
      const nearby = Array.from(offsets(ALERT_MARGIN), (offset) =>
        at(t + offset),
      );
      const safe = nearby.filter((s) => s.clearance >= ALERT_MARGIN);
      // If the local sector has no safe slot, reach just far enough for the
      // nearest one. A narrow fan must not become a full colour wheel merely
      // because the terminal has seven distinct slots somewhere on it.
      const eligible = safe.length > 0 ? safe : [closest(at, t)];
      for (const s of eligible) if (!slots.has(s.hex)) slots.set(s.hex, s);
    }
    const choices = [...slots.values()].sort(
      (a, b) => position(a) - position(b),
    );
    let last = -1;
    const selected = order.map((t, i) => {
      const enough = choices.length >= order.length;
      const remaining = order.length - i;
      const lo = enough
        ? last + 1
        : Math.max(0, last, choices.length - remaining);
      const hi = enough
        ? choices.length - remaining
        : Math.min(last + 1, choices.length - 1);
      const target = wrap(t - cut);
      let pick = lo;
      for (let k = lo + 1; k <= hi; k++)
        if (
          Math.abs(position(choices[k]!) - target) <
          Math.abs(position(choices[pick]!) - target)
        )
          pick = k;
      last = pick;
      return choices[pick]!;
    });
    return turns.map((t) => selected[order.indexOf(t)]!);
  });
}

// Where a scheme point sits: the root whose wheel it turns, and how far.
// An arc point between two roots turns the chromatic one to their OKLCH
// midpoint along the shorter arc.
function centreOf(
  p: Palette,
  point: SchemePoint,
): { root: RootHue; turn: number } {
  if (point.startsWith("turn-"))
    return { root: "primary", turn: Number(point.slice("turn-".length)) };
  const [a, b] = ARC[point as keyof typeof ARC];
  const from = Oklch.fromRgba(p.get(a)),
    to = Oklch.fromRgba(p.get(b));
  const root = from.c < ACHROMATIC ? b : a;
  return { root, turn: from.mix(to, 0.5).h - Oklch.fromRgba(p.get(root)).h };
}

const roles = memoPerPalette<PaletteHue>();
export function decorRole(
  p: Palette,
  hue: RootHue | HarmonyPoint,
  depth: ColorDepth = ColorDepth.TRUECOLOR,
  suffix: Suffix = "",
): PaletteHue {
  if (hue === "primary" || hue === "secondary" || hue === "accent") return hue;
  return roles(p, `${hue}|${depth}|${suffix}`, () => {
    const [point, spokeOf] = hue.split("/fan-") as [SchemePoint, string];
    const [spread, count, index] = spokeOf.split("-").map(Number);
    const { root, turn } = centreOf(p, point);
    // An achromatic root has no hue to turn, so it keeps its own ladder.
    if (polar(p.get(root)).hue === undefined) return root;
    // Anchor every rung on the fan fitted at truecolour, then turn the same
    // rich-js rung only as far as its displayed colour needs at this depth.
    return fitFan(
      p,
      { root, centre: turn, spread: spread!, count: count! },
      depth,
      suffix,
    )[index!]!.role;
  });
}

const turns = (...degrees: number[]): readonly SchemePoint[] =>
  degrees.map((d): SchemePoint => `turn-${d}`);
const goldenAngle = 180 * (3 - Math.sqrt(5));
// Each scheme's points, in the order the bar steps through them.
const SCHEME_POINTS = {
  "harmony-analogous": turns(0),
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
  "harmony-arc": [
    "arc-start",
    "arc-first-half",
    "arc-middle",
    "arc-second-half",
    "arc-end",
  ],
} as const satisfies Record<string, readonly SchemePoint[]>;
export type HarmonyName = keyof typeof SCHEME_POINTS;
export const isHarmonyName = (name: string): name is HarmonyName =>
  Object.hasOwn(SCHEME_POINTS, name);

// [LAW:dataflow-not-control-flow] The knobs shape every scheme the same way:
// each point becomes a fan of `count` hues `spread` degrees apart, centred on
// it, and a row holds each hue for `run` places. The hues go spoke by spoke,
// each spoke visiting every point, so a short row already walks the scheme.
// Analogous is the scheme of one point: the plain fan.
// [LAW:no-shared-mutable-globals] One immutable variation per scheme and
// knob values. Stable identity lets unchanged placements keep their drawing.
const built = new Map<string, Variation>();
export function harmonyVariation(
  name: HarmonyName,
  { harmonySpread, harmonyCount, harmonyRun }: FanSettings,
): Variation {
  const key = `${name}/${harmonySpread}/${harmonyCount}/${harmonyRun}`;
  let variation = built.get(key);
  if (variation === undefined) {
    const hues = Array.from({ length: harmonyCount }, (_, i) =>
      SCHEME_POINTS[name].map(
        (point): HarmonyPoint =>
          `${point}/fan-${harmonySpread}-${harmonyCount}-${i}`,
      ),
    ).flat() as unknown as Lineage;
    variation = {
      hues,
      open: hues,
      // The settings boundary admitted the integer run in 2..8.
      run: harmonyRun as RunLength,
      keystones: [],
      lightWithHue: true,
    };
    built.set(key, variation);
  }
  return variation;
}

// The knob values, interned, so a render that reads them unchanged hands on
// the same object and nothing downstream sees a changed look.
const knobs = new Map<string, FanSettings>();
export function harmonyKnobs({
  harmonySpread,
  harmonyCount,
  harmonyRun,
}: FanSettings): FanSettings {
  const key = `${harmonySpread}/${harmonyCount}/${harmonyRun}`;
  let held = knobs.get(key);
  if (held === undefined) {
    held = { harmonySpread, harmonyCount, harmonyRun };
    knobs.set(key, held);
  }
  return held;
}

const RESTING_KNOBS = harmonyKnobs({
  harmonySpread: FAN_SETTINGS.harmonySpread.floor,
  harmonyCount: FAN_SETTINGS.harmonyCount.floor,
  harmonyRun: FAN_SETTINGS.harmonyRun.floor,
});

// Every scheme at the knobs' resting values: the catalogue a preview or a
// table of variations reads. A render builds its own at its knobs.
export const HARMONY_SCHEMES = Object.fromEntries(
  Object.keys(SCHEME_POINTS).map((name) => [
    name,
    harmonyVariation(name as HarmonyName, RESTING_KNOBS),
  ]),
) as Record<HarmonyName, Variation>;
