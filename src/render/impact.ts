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
import { gap, type Section, type Replacement } from "./sections.js";

// [LAW:types-are-the-program] Transferring tiles must stay at their
// release coordinates. A lettering effect owns glyphs, never a tile mask.
type Paint =
  | { readonly kind: "whole" }
  | { readonly kind: "transfer"; readonly tiles: readonly Rect[] }
  | {
      readonly kind: "letters";
      readonly text: ReadonlyMap<Glyph["id"], string>;
    };

interface Surface {
  readonly paint: Paint;
  readonly edge: ReadonlyArray<{ tile: Rect; heat: number }>;
  readonly air: readonly Gathering[];
  readonly strain: number;
}
const intact: Surface = {
  paint: { kind: "whole" },
  edge: [],
  air: [],
  strain: 0,
};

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
        return {
          ...intact,
          strain,
          edge,
          paint:
            ms < cue.impact ? intact.paint : { kind: "transfer", tiles: mask },
        };
      },
    };
  };
}

export function landing(choose: (cue: Cue) => Approach = varied): Effect {
  return (cue) => {
    const gatherAt = gather(cue, choose(cue));
    return {
      launches: pointBurst(cue),
      draw(ms) {
        if (ms >= cue.impact) return intact;
        const { air, seated } = gatherAt(ms);
        return { ...intact, air, paint: { kind: "transfer", tiles: seated } };
      },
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
    draw: (_, solid) => ({
      ...intact,
      paint: { kind: "letters", text: paintGlyphs(paint, [solid]) },
    }),
  });
}

function separation(a: Section, b: Section) {
  let nearest = Infinity;
  for (const p of a.boxes)
    for (const q of b.boxes) nearest = Math.min(nearest, gap(p, q));
  return nearest / a.boxes[0]!.h;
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
  readonly source: "before" | "after";
  readonly shift: number;
  readonly light: number;
}

/** Compose two fitted pixel drawings over one physical floor.
 *
 *     const motion = { ...fromJuiced, enter: landing(() => orbit) };
 *     const change = impact(before, after, { seed, floor, motion });
 *     const frame = change.at(elapsed);
 *
 * Time is measured in milliseconds. Seek freely until frame.done.
 */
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
  // [LAW:decomposition] Each fitted section has a single source drawing.
  // Prepare the releases and distances once, even if a seek skips the break.
  const sections = new Map<
    Section,
    {
      source: Face["source"];
      draw: ReturnType<Effect>["draw"];
      distances: Map<Cue, number>;
    }
  >();
  const launches: Launch[] = [];
  function prepare(
    section: Section,
    source: Face["source"],
    draw: ReturnType<Effect>["draw"],
  ) {
    const distances = new Map(
      plan.cues.map((c) => [c, separation(section, c.section)]),
    );
    sections.set(section, { source, draw, distances });
  }
  for (const cue of plan.cues) {
    const effect = motion[cue.kind](cue);
    prepare(cue.section, cue.kind === "exit" ? "before" : "after", effect.draw);
    for (const launch of effect.launches) launches.push(launch);
  }
  for (const section of plan.held) prepare(section, "after", () => intact);
  const flight = simulate(launches, { floor });
  const { duration } = plan;
  const lastEnd = Math.max(0, ...plan.cues.map((cue) => cue.end));

  function at(ms: number) {
    const { solids, aftermath } = sample(plan, ms);
    const { particles, done } = flight(ms);
    const faces: Face[] = solids.map((solid) => {
      const { section } = solid;
      const { source, draw, distances } = sections.get(section)!;
      const surface = solid.phase === "moving" ? draw(ms, solid) : intact;
      let shift = 0,
        light = 0;
      for (const { cue, age } of aftermath) {
        const distance = distances.get(cue)!;
        const response = motion.response(
          age,
          distance,
          section === cue.section,
        );
        if (Math.abs(response.shift) > Math.abs(shift)) shift = response.shift;
        light = Math.max(light, response.light);
      }
      // [LAW:one-source-of-truth] During transfer the mask and the
      // particle origins share fitted coordinates, even under another hit.
      return {
        solid,
        source,
        ...surface,
        shift: surface.paint.kind === "transfer" ? 0 : shift,
        light: Math.max(light, surface.strain * 0.62),
      };
    });
    // [LAW:one-source-of-truth] Avoid fractional seams at rest. Partial
    // replays already show the destination's held readings at time zero.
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
