import {
  clearance,
  materialPlayback,
  planeFlight,
  type Attachment,
  type Fixture,
  type Loading,
  type MaterialAssembly,
  type MaterialSupply,
  type MaterialFrame,
  type Observation,
  type Region,
} from "@promptctl/candymotion";
import { draws, seedByCodePoint, seedIndex } from "../utils/seed.js";
import {
  ground,
  intersect,
  type Segment,
  type Layout,
} from "./shatter-layout.js";

import { ignition } from "./shatter-ignition.js";
import {
  entryStyles,
  exitStyles,
  palette,
  type ShatterStyle,
  type SurfaceStyle,
} from "./shatter-style.js";
export type { EntryStyle, ExitStyle, ShatterStyle } from "./shatter-style.js";

const frequency = 120;
const center = ({ x, y, w, h }: Region) => ({ x: x + w / 2, y: y + h / 2 });

// A beat belongs to a fitted placement. Wrapping it onto another line
// contributes more matter to the same beat.
function beats(layout: Layout, seed: number, phase: "exit" | "enter") {
  const anchors = new Map<string, { x: number; y: number }>();
  for (const { group, box } of layout)
    if (!anchors.has(group)) anchors.set(group, center(box));
  const lines = Array.from(new Set([...anchors.values()].map((p) => p.y))).sort(
    (a, b) => a - b,
  );
  const direction = seedIndex(seedByCodePoint(seed, phase + "/auto/0"), 6);
  const order = [...anchors].sort(([, a], [, b]) => {
    const dx = a.x - b.x,
      dy = a.y - b.y;
    switch (direction) {
      case 0:
        return dy || dx;
      case 1:
        return dy || (lines.indexOf(a.y) % 2 ? -dx : dx);
      case 2:
        return dx || dy;
      case 3:
        return -dx || dy;
      case 4:
        return Math.abs(a.x) - Math.abs(b.x) || dy;
      default:
        return Math.abs(b.x) - Math.abs(a.x) || dy;
    }
  });
  return new Map(order.map(([group], i) => [group, (i * 18) / frequency]));
}

function attachments(segment: Segment) {
  const support: Fixture = {
    id: Symbol(segment.group),
    center: center(segment.box),
    mass: segment.pieces.reduce((m, p) => m + p.area, 0) / 128,
    suspension: { frequency: 24, dampingRatio: 25 / 48 },
  };
  return segment.pieces.map(
    ({ id, box, area }): Attachment => ({
      id: Symbol("bond"),
      rest: center(box),
      endpoints: {
        support,
        piece: {
          id: Symbol(id.description),
          mass: area / 32,
          radius: Math.hypot(box.w, box.h) / 2,
        },
      },
    }),
  );
}
const minimumCooling = 1.32;
const conduction = 1.5;
const cold = 0.045;
const cooling = (mass: number) =>
  minimumCooling + 0.76 / Math.max(0.42, Math.sqrt(mass));
const maximumLandingHeat = 0.7;
export const coolingTime =
  Math.log(maximumLandingHeat / cold) / (minimumCooling + conduction);
const sectionSeed = (seed: number, layer: number, i: number) =>
  seedByCodePoint(seedByCodePoint(seed, "layer/" + layer), "section/" + i);

function depart(segment: Segment, start: number, seed: number): Loading {
  const displacement = 3.5 + draws(seed)("strength") * 2.4;
  return {
    kind: "load",
    stroke: { start, duration: 0.1, travel: displacement },
    strength: { displacement, waveSpeed: 1200, frequency: 115, rebound: 0.45 },
    mounts: attachments(segment).map((bond, i) => {
      const noise = draws(seedByCodePoint(seed, "cut/" + i));
      const { support, piece } = bond.endpoints;
      const dx = bond.rest.x - support.center.x,
        dy = bond.rest.y - support.center.y;
      return {
        bond,
        input: {
          bearing:
            dx || dy
              ? Math.atan2(dy, dx) + 3.55 * (noise("spray") - 0.5)
              : noise("spray") * Math.PI * 2,
          share:
            Math.min(1, piece.mass / 0.34) * (0.12 + 0.74 * noise("energy")),
          spin: (noise("spin") - 0.5) / 6,
          lifetime: -Math.log(cold) / cooling(piece.mass),
        },
      };
    }),
  };
}

function feed(segment: Segment, start: number, seed: number): MaterialSupply {
  const schedule = draws(seed);
  return {
    kind: "supply",
    start,
    socket: {
      translation: { frequency: 15, dampingRatio: 0.605 },
      rotation: { frequency: 31, dampingRatio: 0.9 },
      alignment: 0.19,
      tolerance: 1.6,
    },
    mounts: attachments(segment).map((bond, i) => {
      const noise = draws(seedByCodePoint(seed, "cloud/" + i));
      const phase = noise("bearing") * Math.PI * 2,
        reach = 50 + 170 * noise("reach");
      const x = Math.cos(phase),
        y = Math.sin(phase);
      const { support, piece } = bond.endpoints;
      return {
        bond,
        input: {
          delay: 0.44 * schedule("feed/" + i) ** 2,
          pose: {
            x: support.center.x + reach * x,
            y: Math.min(
              ground - piece.radius,
              support.center.y + reach * y * 0.78,
            ),
            velocity: { x: -135 * y, y: 135 * x - 55 },
            angle: phase,
            spin: 46 * (noise("spin") - 0.5),
          },
        },
      };
    }),
  };
}

export interface Lettering {
  draw: number;
  resolved: number;
}
const seconds = (value: number) => Math.round(value * frequency) / frequency;
const letterDuration = 0.9;
function lettering(
  elapsed: number,
  landed: number,
  phase: Phase,
): Lettering | undefined {
  if (elapsed < 0 || (phase === "entry" && landed >= letterDuration)) return;
  const p = Math.min(1, Math.max(0, landed) / letterDuration);
  const cubic = 1 - (1 - p) ** 3;
  const resolved = 0.25 * p + 0.75 * cubic;
  const integral = phase === "entry" ? cubic / 3 - p : -cubic / 3;
  return {
    draw: Math.floor(60 * (elapsed + 0.9 * letterDuration * integral)),
    resolved: phase === "entry" ? resolved : 1 - resolved,
  };
}

// Clearance releases the fitted footprint. The smoke can keep rising
// while another label is already gathering in that same space.
const duration = {
  burn: { clear: 0.46, exit: 1.18, entry: 0.72 },
  smoke: { clear: 0.44, exit: 0.68, entry: 0.68 },
  teleport: { clear: 0.41, exit: 0.52, entry: 0.5 },
  scan: { clear: 0.58, exit: 0.58, entry: 0.58 },
  scramble: {
    clear: letterDuration,
    exit: letterDuration,
    entry: letterDuration,
  },
} satisfies Record<
  SurfaceStyle,
  { clear: number; exit: number; entry: number }
>;

type Phase = "exit" | "entry";
type Reading = MaterialFrame["fixtures"][number];
interface Surface {
  kind: "surface";
  effect: SurfaceStyle;
  phase: Phase;
  seed: number;
  clearAt: number;
  ignition: ReturnType<typeof ignition>;
}

export type VisibleSegment = { scramble: boolean; lettering?: Lettering } & (
  | ({ kind: "physical"; strain: number } & Reading)
  | (Surface & { progress: number })
);

type Plan = {
  group: string;
  start: number;
  clear: number;
  scramble: boolean;
} & (
  | { kind: "physical"; index: number; travel: number }
  | { kind: "surface"; surface: Surface; duration: number }
);

export function shatterMotion(
  source: Layout,
  next: Layout,
  seed: number,
  style: ShatterStyle = { exit: "shatter", entry: "assemble" },
) {
  const assemblies: MaterialAssembly[] = [];
  let lastSurface = 0;

  function plan(layout: Layout, starts: Map<string, number>, phase: Phase) {
    const leaving = phase === "exit";
    const choose = leaving
      ? palette(exitStyles, style.exit, seed, "exit")
      : palette(entryStyles, style.entry, seed, "entry");
    const overlay = leaving
      ? (style.exitScramble ?? false)
      : (style.scramble ?? true);
    // Each wrapped control has one effect and one beat. Choose before
    // ordering so a change of direction cannot shuffle a mixed palette.
    const choices = new Map<string, ReturnType<typeof choose>>();
    const segments = layout.map((segment, i) => {
      const { group } = segment;
      if (!choices.has(group)) choices.set(group, choose(choices.size));
      return {
        segment,
        effect: choices.get(group)!,
        start: starts.get(group)!,
        seed: sectionSeed(seed, leaving ? 0 : 1, i),
      };
    });
    const fires = segments.flatMap(({ effect, segment, start }) =>
      effect === "burn" ? [{ contour: segment, start }] : [],
    );
    return segments.map(({ segment, effect, start, seed }): Plan => {
      const group = segment.group;
      const scramble = effect === "scramble" || overlay;
      if (effect === "shatter" || effect === "assemble") {
        const assembly =
          effect === "shatter"
            ? depart(segment, start, seed)
            : feed(segment, start, seed);
        const index = assemblies.push(assembly) - 1;
        return {
          group,
          start,
          scramble,
          kind: "physical",
          index,
          travel: assembly.kind === "load" ? assembly.strength.displacement : 0,
          clear:
            assembly.kind === "load" ? clearance(assembly, frequency) : start,
        };
      }
      const span = seconds(duration[effect][phase]);
      const clear = seconds(duration[effect].clear);
      const clearAt = leaving ? clear / span : effect === "burn" ? 0.8 : 0.65;
      lastSurface = Math.max(lastSurface, start + span);
      const fire = effect === "burn" ? { contour: segment, start } : undefined;
      return {
        group,
        start,
        scramble,
        kind: "surface",
        duration: span,
        clear: start + clear,
        surface: {
          kind: "surface",
          effect,
          phase,
          seed,
          clearAt,
          ignition: ignition(seed, fires, fire),
        },
      };
    });
  }

  const departing = plan(source, beats(source, seed, "exit"), "exit");
  const clear = departing.map((part) => part.clear);
  const openings = beats(next, seed, "enter");
  // Preserve the interval after a delayed beat. All spans need clearance
  // before the first span of a wrapped control can begin gathering.
  let delay = 0;
  for (const [group, beat] of openings) {
    for (const dest of next)
      if (dest.group === group)
        source.forEach((src, i) => {
          if (intersect(src, dest)) delay = Math.max(delay, clear[i]! - beat);
        });
    openings.set(group, delay + beat);
  }
  const arriving = plan(next, openings, "entry");
  const population = assemblies.length
    ? materialPlayback(
        assemblies,
        { frequency, medium: { radius: 13, rate: 1.6 } },
        () =>
          planeFlight({
            gravity: 1600,
            floor: ground,
            drag: 0.34,
            friction: 0.26,
            restitution: 0.34,
          }),
      )
    : undefined;

  function sample(time: number) {
    const frame: MaterialFrame = population?.sample(time) ?? {
      time,
      fixtures: [],
      idle: true,
    };
    const landed = new Map<string, number>();
    for (const part of arriving) {
      if (part.kind !== "physical" || !part.scramble) continue;
      const captured = frame.fixtures[part.index]!.capturedAt;
      landed.set(
        part.group,
        Math.max(captured ?? Infinity, landed.get(part.group) ?? 0),
      );
    }
    function read(part: Plan, phase: Phase): VisibleSegment {
      const elapsed = time - part.start;
      const { scramble } = part;
      if (part.kind === "surface") {
        const seat =
          phase === "exit" || part.surface.effect === "scramble"
            ? 0
            : part.duration;
        return {
          ...part.surface,
          progress: elapsed / part.duration,
          scramble,
          lettering:
            scramble && (phase === "entry" || elapsed < part.duration)
              ? lettering(elapsed, elapsed - seat, phase)
              : undefined,
        };
      }
      const fixture = frame.fixtures[part.index]!;
      return {
        ...fixture,
        kind: "physical",
        scramble,
        strain: part.travel
          ? Math.min(1, Math.max(0, fixture.displacement / part.travel))
          : 0,
        lettering: scramble
          ? lettering(
              elapsed,
              phase === "exit" ? elapsed : time - landed.get(part.group)!,
              phase,
            )
          : undefined,
      };
    }
    const incoming = arriving.map((p) => read(p, "entry"));
    return {
      time,
      clearance: clear,
      outgoing: departing.map((p) => read(p, "exit")),
      incoming,
      idle:
        frame.idle &&
        time >= lastSurface &&
        incoming.every((s) => !s.lettering),
    };
  }
  return { sample, dispose: () => population?.dispose() };
}
export type ShatterFrame = ReturnType<
  ReturnType<typeof shatterMotion>["sample"]
>;
export function glow(mass: number, age: number, piece: Observation) {
  let rate = cooling(mass);
  let initial = piece.phase === "free" ? 1 : 0.5;
  if (piece.phase === "attached") {
    if (!piece.landing) return 0;
    // Retain the heat of the flight, then add the energy dissipated at
    // capture. Contact opens a second path into the support.
    const { flightSeconds, speedSquared } = piece.landing;
    const retained = initial * Math.exp(-flightSeconds * rate);
    initial = Math.min(
      maximumLandingHeat,
      (retained < cold ? 0 : retained) + speedSquared / 200_000,
    );
    rate += conduction;
  }
  const heat = initial * Math.exp(-age * rate);
  return heat < cold ? 0 : heat;
}
