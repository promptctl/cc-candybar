import {
  clearance,
  materialPlayback,
  planeFlight,
  type Attachment,
  type Fixture,
  type Loading,
  type Supply,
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

function feed(segment: Segment, start: number, seed: number): Supply {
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
function lettering(elapsed: number, landed: number): Lettering | undefined {
  if (landed >= 0.9) return;
  const p = Math.max(0, landed) / 0.9;
  const ease = 1 - (1 - p) ** 3;
  return {
    draw: Math.floor(60 * (elapsed + 0.81 * (ease / 3 - p))),
    resolved: 0.25 * p + 0.75 * ease,
  };
}
type Reading = MaterialFrame["fixtures"][number];
export interface VisibleSegment extends Reading {
  strain: number;
  lettering?: Lettering;
}

export function shatterMotion(source: Layout, next: Layout, seed: number) {
  const exit = beats(source, seed, "exit");
  const loads = source.map((s, i) =>
    depart(s, exit.get(s.group)!, sectionSeed(seed, 0, i)),
  );
  const clear = loads.map((load) => clearance(load, frequency));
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
  const supplies = next.map((s, i) =>
    feed(s, openings.get(s.group)!, sectionSeed(seed, 1, i)),
  );
  const population = materialPlayback(
    [...loads, ...supplies],
    { frequency, medium: { radius: 13, rate: 1.6 } },
    () =>
      planeFlight({
        gravity: 1600,
        floor: ground,
        drag: 0.34,
        friction: 0.26,
        restitution: 0.34,
      }),
  );
  function sample(time: number) {
    const frame = population.sample(time);
    const outgoing: VisibleSegment[] = frame.fixtures
      .slice(0, source.length)
      .map((f, i) => ({
        ...f,
        strain: Math.min(
          1,
          Math.max(0, f.displacement / loads[i]!.strength.displacement),
        ),
      }));
    const built = frame.fixtures.slice(source.length);
    const last = new Map<string, number>();
    built.forEach(({ capturedAt }, i) => {
      const key = next[i]!.group;
      last.set(key, Math.max(capturedAt ?? Infinity, last.get(key) ?? 0));
    });
    const incoming: VisibleSegment[] = built.map((f, i) => {
      const { group } = next[i]!,
        elapsed = time - openings.get(group)!;
      return {
        ...f,
        strain: 0,
        lettering:
          elapsed < 0 ? undefined : lettering(elapsed, time - last.get(group)!),
      };
    });
    return {
      time,
      clearance: clear,
      outgoing,
      incoming,
      idle: frame.idle && incoming.every((s) => !s.lettering),
    };
  }
  return { sample, dispose: population.dispose };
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
