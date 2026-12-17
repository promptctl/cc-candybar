import { gather, varied, type Approach, type Gathering } from "./approach.js";
import {
  choreograph,
  refitEntrances,
  sample,
  tap,
  type Choreography,
  type Cue,
  type Solid,
} from "./choreography.js";
import {
  hasLabel,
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
import type { Impulse } from "./metal.js";
import { simulate } from "./particles.js";
import type { Picture, Rect } from "./picture.js";
import { recoil, responseOf, strongest, type Response } from "./response.js";
import {
  changingSections,
  nearestGap,
  type Section,
  type Replacement,
} from "./sections.js";

// [LAW:types-are-the-program] Transferring tiles must stay at their
// release coordinates. A lettering effect owns glyphs, never a tile mask.
type Paint =
  | { readonly kind: "whole" }
  | { readonly kind: "transfer"; readonly tiles: readonly Rect[] }
  | {
      readonly kind: "letters";
      readonly text: ReturnType<typeof paintGlyphs>;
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

export { recoil };

export interface Composition {
  readonly schedule: typeof choreograph<"pixels">;
  readonly exit: Effect;
  readonly enter: Effect;
  readonly response: Response;
}

export const shatter: Composition = {
  schedule: choreograph,
  exit: fracture(),
  enter: landing(),
  response: recoil,
};
export const toJuiced: Composition = { ...shatter, enter: lettering() };
export const fromJuiced: Composition = { ...shatter, exit: lettering() };

const still: Effect = () => ({ launches: [], draw: () => intact });

// [LAW:composability] Excite one fitted label and its neighbours with
// one component of a landing. No rupture, replacement or particle launch.
export function responseOnly(component: "shift" | "light"): Composition {
  const { response, duration } = responseOf(
    component === "shift" ? ["recoil"] : ["flash", "reflection"],
  );
  return {
    exit: still,
    enter: still,
    schedule(before, after, seed) {
      const { incoming } = changingSections(before, after, "all");
      const labels = incoming.filter(hasLabel);
      const target = labels[Math.floor(labels.length / 2)] ?? incoming[0];
      return target
        ? tap(incoming, target, seed, duration)
        : { held: [], cues: [], duration: 0 };
    },
    response,
  };
}

export interface Face extends Surface {
  readonly solid: Solid;
  readonly source: "before" | "after";
  readonly shift: number;
  readonly light: number;
}

function prepare(plan: Choreography, effectOf: Effect) {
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
  function add(
    section: Section,
    source: Face["source"],
    draw: ReturnType<Effect>["draw"],
  ) {
    const height = section.boxes[0]!.h;
    const distances = new Map(
      plan.cues.map((c) => [c, nearestGap(section.boxes, c.section) / height]),
    );
    sections.set(section, { source, draw, distances });
  }
  for (const cue of plan.cues) {
    const effect = effectOf(cue);
    add(cue.section, cue.kind === "exit" ? "before" : "after", effect.draw);
    for (const launch of effect.launches) launches.push(launch);
  }
  for (const section of plan.held) add(section, "after", () => intact);
  return { sections, plan, launches };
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
    impulses,
  }: {
    seed: number;
    floor: number;
    replace?: Replacement;
    motion?: Composition;
    impulses?: readonly Impulse[];
  },
) {
  const original = motion.schedule(before, after, seed, replace);
  // The departing picture is fixed. Its release front survives every
  // reading from the live destination, including seeks through the break.
  const exits = new Map(
    original.cues
      .filter((c) => c.kind === "exit")
      .map((c) => [c, motion.exit(c)]),
  );
  const effectOf = (cue: Cue) =>
    cue.kind === "exit" ? exits.get(cue)! : motion.enter(cue);
  let fitted = prepare(original, effectOf);
  const flight = simulate(fitted.launches, { floor, impulses });
  const duration = () => Math.max(fitted.plan.duration, flight.coldAt());
  function refit(ms: number, next: Picture<"pixels">) {
    const { incoming, held } = changingSections(before, next, replace ?? "all");
    const plan = refitEntrances(original, incoming, held);
    fitted = prepare(plan, effectOf);
    flight.reschedule(ms, fitted.launches);
  }
  function at(ms: number) {
    const { plan, sections } = fitted;
    const { solids, aftermath, nextSolid } = sample(plan, ms);
    const { particles } = flight(ms);
    const faces: Face[] = solids.map((solid) => {
      const { section } = solid;
      const { source, draw, distances } = sections.get(section)!;
      const surface = solid.phase === "moving" ? draw(ms, solid) : intact;
      const { shift, light } = strongest(aftermath, ({ cue, age }) =>
        motion.response(age, distances.get(cue)!, section === cue.section),
      );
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
    // The face is native again as soon as recoil stops. Reflected light
    // can finish independently in the air above the live readings.
    const settled = nextSolid === Infinity && faces.every((f) => !f.shift);
    const whole = initial
      ? ("before" as const)
      : settled
        ? ("after" as const)
        : undefined;
    return { faces, whole, particles, done: ms >= duration() };
  }
  return {
    get duration() {
      return duration();
    },
    get plan() {
      return fitted.plan;
    },
    at,
    refit,
  };
}
export type ImpactFrame = ReturnType<ReturnType<typeof impact>["at"]>;
