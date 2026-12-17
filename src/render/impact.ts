import { gather, varied, type Approach, type Gathering } from "./approach.js";
import { choreograph, sample, type Cue, type Solid } from "./choreography.js";
import {
  paintGlyphs,
  scrambleIn,
  type GlyphAnimation,
} from "./glyph-motion.js";
import {
  movingFront,
  pointBurst,
  type Launch,
  type ReleasedTile,
} from "./launch.js";
import { simulate } from "./particles.js";
import type { Picture, Rect, Glyph } from "./picture.js";
import type { Section, Replacement } from "./sections.js";

// [LAW:composability] Prepare the releases once, before the first frame.
// A sparse replay can skip a whole fracture without losing its fragments.
interface Surface {
  readonly mask?: readonly Rect[];
  readonly edge?: ReadonlyArray<{ tile: Rect; heat: number }>;
  readonly air?: readonly Gathering[];
  readonly strain?: number;
  readonly text?: ReadonlyMap<Glyph["id"], string>;
}

type Moving = Extract<Solid, { phase: "moving" }>;
type Effect = (cue: Cue) => {
  readonly launches: readonly Launch[];
  readonly draw: (ms: number, solid: Moving) => Surface;
};

export function fracture(
  front: (cue: Cue) => readonly ReleasedTile[] = movingFront,
): Effect {
  return (cue) => {
    const launches = front(cue);
    return {
      launches,
      draw(ms) {
        const time = (ms - cue.start) / (cue.impact - cue.start);
        const strain = ms < cue.impact ? time ** 3 : 0;
        const mask: Rect[] = [];
        const edge = [];
        for (const { at, tile } of launches) {
          if (ms >= at) continue;
          mask.push(tile);
          if (at - ms < 19) edge.push({ tile, heat: 1 - (at - ms) / 19 });
        }
        return { strain, edge, mask: ms < cue.impact ? undefined : mask };
      },
    };
  };
}

export function landing(choose: (cue: Cue) => Approach = varied): Effect {
  return (cue) => {
    const gatherAt = gather(cue, choose(cue));
    return {
      launches: pointBurst(cue),
      draw: (ms) => (ms < cue.impact ? gatherAt(ms) : {}),
    };
  };
}

// [LAW:one-source-of-truth] The host may have drawn only part of a run.
// Sample its actual glyph identities in place, including a wrapped cursor.
export function lettering(
  paint: GlyphAnimation["glyphs"] = scrambleIn.glyphs,
): Effect {
  return (cue) => ({
    launches: pointBurst(cue),
    draw: (_, solid) => ({ text: paintGlyphs(paint, [solid]) }),
  });
}

function separation(a: Section, b: Section) {
  let gap = Infinity;
  for (const p of a.boxes)
    for (const q of b.boxes)
      gap = Math.min(
        gap,
        Math.hypot(
          Math.max(0, p.x - q.x - q.w, q.x - p.x - p.w),
          Math.max(0, p.y - q.y - q.h, q.y - p.y - p.h),
        ),
      );
  return gap;
}

// A single impulse, with the peak displaced by less than two pixels.
// Distance is in fitted row heights, so a wrapped neighbor responds too.
export function recoil(age: number, distance: number, direct: boolean) {
  const reach = direct ? 1 : 0.45 * Math.exp(-distance / 1.7);
  return {
    shift: age >= 100 ? 0 : 1.7 * Math.sin((Math.PI * age) / 100) * reach,
    light: age >= 860 ? 0 : reach * Math.exp(-age / 158),
  };
}

export interface Composition {
  readonly exit: Effect;
  readonly enter: Effect;
  readonly response: typeof recoil;
}

export const shatter: Composition = {
  exit: fracture(),
  enter: landing(),
  response: recoil,
};
export const toJuiced: Composition = { ...shatter, enter: lettering() };
export const fromJuiced: Composition = { ...shatter, exit: lettering() };

export interface Face extends Surface {
  readonly solid: Solid;
  readonly shift: number;
  readonly light: number;
}

export function impact(
  before: Picture<"pixels">,
  after: Picture<"pixels">,
  {
    seed,
    floor,
    replace,
    motion = shatter,
  }: {
    seed: number;
    floor: number;
    replace?: Replacement;
    motion?: Composition;
  },
) {
  const plan = choreograph(before, after, seed, replace);
  const effects = new Map(plan.cues.map((cue) => [cue, motion[cue.kind](cue)]));
  const launches = [...effects.values()].flatMap((effect) => effect.launches);
  const flight = simulate(launches, { floor });
  const { duration } = plan;
  const lastEnd = Math.max(0, ...plan.cues.map((cue) => cue.end));

  function at(ms: number) {
    const { solids, aftermath } = sample(plan, ms);
    const { particles, done } = flight(ms);
    const faces: Face[] = solids.map((solid) => {
      const { section } = solid;
      const surface =
        solid.phase === "moving" ? effects.get(solid.cue)!.draw(ms, solid) : {};
      let shift = 0,
        light = 0;
      for (const { cue, age } of aftermath) {
        const distance = separation(section, cue.section) / section.boxes[0]!.h;
        const response = motion.response(
          age,
          distance,
          section === cue.section,
        );
        shift = Math.max(shift, response.shift);
        light = Math.max(light, response.light);
      }
      // [LAW:one-source-of-truth] During transfer the mask and the
      // particle origins share fitted coordinates, even under another hit.
      return { solid, ...surface, shift: surface.mask ? 0 : shift, light };
    });
    // [LAW:one-source-of-truth] Keep the whole native face at both
    // boundaries. Separately clipped fractional advances can show seams.
    const initial =
      ms <= 0 &&
      !plan.held.length &&
      plan.cues.some((cue) => cue.kind === "exit");
    const settled = ms >= lastEnd && faces.every((f) => !f.shift && !f.light);
    const whole = initial
      ? ("before" as const)
      : settled
        ? ("after" as const)
        : undefined;
    return { faces, whole, particles, done: ms >= duration && done };
  }
  return { plan, at };
}
export type ImpactFrame = ReturnType<ReturnType<typeof impact>["at"]>;
