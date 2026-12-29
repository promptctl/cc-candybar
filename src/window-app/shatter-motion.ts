import { draws, seedByCodePoint, seedIndex } from "../utils/seed.js";
import {
  ground,
  intersect,
  type Segment,
  type Layout,
  type Region,
} from "./shatter-layout.js";
import {
  air,
  carried,
  fly,
  rebound,
  stationary,
  still,
  type Grain,
  type Ink,
  type Pose,
  type Rail,
} from "./ink-particles.js";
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
const dt = 1 / frequency;
const gravity = 1600;
const seconds = (value: number) => Math.round(value * frequency) * dt;
const center = ({ x, y, w, h }: Region) => ({ x: x + w / 2, y: y + h / 2 });

// N placements have N − 1 gaps. Sample both endpoints across each
// wave's own gaps regardless of the direction it travels.
function gapSeconds(index: number, count: number) {
  const progress = index / Math.max(1, count - 1);
  const rate = 0.75 + (8 - 0.75) * progress ** 2;
  return 0.15 / rate;
}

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
  // The speed curve spans the gaps between starts. Round the accumulated
  // time so fractional ticks from fast launches carry into the next gap.
  let elapsed = 0;
  return new Map(
    order.map(([group], rank) => {
      if (rank > 0) elapsed += gapSeconds(rank - 1, order.length - 1);
      return [group, seconds(elapsed)];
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

export interface Lettering {
  draw: number;
  resolved: number;
}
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
const stroke = 0.1;
const wave = 1200;
// Loose material leaves the air independently of the presenter's glow.
const debrisSeconds = 1.5;

interface Population {
  readonly rail: Rail;
  readonly pieces: readonly Ink[];
  readonly capturedAt?: number;
}
interface Surface {
  kind: "surface";
  effect: SurfaceStyle;
  phase: Phase;
  seed: number;
  clearAt: number;
  ignition: ReturnType<typeof ignition>;
}
export type VisibleSegment = { scramble: boolean; lettering?: Lettering } & (
  | {
      kind: "physical";
      strain: number;
      displacement: number;
      pieces: readonly Ink[];
      capturedAt?: number;
    }
  | (Surface & { progress: number })
);

type Release = Grain & {
  distance: number;
  impulse: { x: number; y: number; spin: number };
};
type Target = Grain & { delay: number; initial: Pose };
interface Source {
  kind: "break";
  grains: Release[];
  travel: number;
  radius: number;
}
interface Destination {
  kind: "gather";
  grains: Target[];
  mass: number;
}
interface Patch {
  kind: "surface";
  surface: Surface;
  duration: number;
}
interface Plan<T> {
  group: string;
  start: number;
  scramble: boolean;
  action: Patch | T;
}
type Departure = Plan<Source>;

function grains(segment: Segment) {
  return segment.pieces.map(({ area, box }) => ({
    rest: center(box),
    mass: area / 32,
    contact: ground - Math.hypot(box.w, box.h) / 2,
  }));
}
function fracture(segment: Segment, seed: number): Source {
  const origin = center(segment.box);
  const travel = 3.5 + draws(seed)("strength") * 2.4;
  const parts = grains(segment);
  const work =
    (0.5 * parts.reduce((m, p) => m + p.mass, 0) * (115 * travel) ** 2) /
    parts.length;
  let radius = 0;
  const fragments = parts.map((p, i) => {
    const rand = draws(seedByCodePoint(seed, "cut/" + i));
    const dx = p.rest.x - origin.x,
      dy = p.rest.y - origin.y;
    const distance = Math.hypot(dx, dy);
    radius = Math.max(radius, distance);
    const angle = distance
      ? Math.atan2(dy, dx) + 3.55 * (rand("spray") - 0.5)
      : rand("spray") * 2 * Math.PI;
    const fraction =
      Math.min(1, p.mass / 0.34) * (0.12 + 0.74 * rand("energy"));
    const speed = Math.sqrt((2 * work * fraction) / p.mass);
    return {
      ...p,
      distance,
      impulse: {
        x: speed * Math.cos(angle),
        y: speed * Math.sin(angle),
        spin: (speed * (rand("spin") - 0.5)) / 6,
      },
    };
  });
  return { kind: "break", travel, radius, grains: fragments };
}
function gather(segment: Segment, seed: number): Destination {
  const origin = center(segment.box);
  const schedule = draws(seed);
  const targets = grains(segment).map((p, i) => {
    const rand = draws(seedByCodePoint(seed, "cloud/" + i));
    const angle = rand("bearing") * Math.PI * 2;
    const reach = 50 + 170 * rand("reach");
    const cos = Math.cos(angle),
      sin = Math.sin(angle);
    return {
      ...p,
      delay: 0.44 * schedule("feed/" + i) ** 2,
      initial: {
        x: origin.x + reach * cos,
        y: Math.min(p.contact, origin.y + reach * sin * 0.78),
        angle,
        spin: 46 * (rand("spin") - 0.5),
        velocity: { x: -135 * sin, y: 135 * cos - 55 },
      },
    };
  });
  return {
    kind: "gather",
    grains: targets,
    mass: targets.reduce((m, p) => m + p.mass, 0) / 4,
  };
}
function author<T>(
  layout: Layout,
  starts: Map<string, number>,
  seed: number,
  phase: Phase,
  style: ShatterStyle,
  physical: (s: Segment, seed: number) => T,
): Array<Plan<T>> {
  const leaving = phase === "exit";
  const choose = leaving
    ? palette(exitStyles, style.exit, seed, "exit")
    : palette(entryStyles, style.entry, seed, "entry");
  const overlay = leaving
    ? (style.exitScramble ?? false)
    : (style.scramble ?? true);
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
  return segments.map(({ segment, effect, start, seed }) => {
    const timing = {
      group: segment.group,
      start,
      scramble: effect === "scramble" || overlay,
    };
    if (effect === "shatter" || effect === "assemble")
      return { ...timing, action: physical(segment, seed) };
    const span = seconds(duration[effect][phase]);
    const clearAt = leaving
      ? seconds(duration[effect].clear) / span
      : effect === "burn"
        ? 0.8
        : 0.65;
    const fire = effect === "burn" ? { contour: segment, start } : undefined;
    return {
      ...timing,
      action: {
        kind: "surface",
        duration: span,
        surface: {
          kind: "surface",
          effect,
          phase,
          seed,
          clearAt,
          ignition: ignition(seed, fires, fire),
        },
      },
    };
  });
}
function schedule(
  source: Layout,
  next: Layout,
  seed: number,
  style: ShatterStyle,
) {
  const outgoing = author(
    source,
    beats(source, seed, "exit"),
    seed,
    "exit",
    style,
    fracture,
  );
  const openings = beats(next, seed, "enter");
  const order = Array.from(openings, ([group, beat]) => ({
    group,
    beat,
    overlaps: source.flatMap((src, i) =>
      next.some((dest) => dest.group === group && intersect(src, dest))
        ? [i]
        : [],
    ),
  }));
  const incoming = author(next, openings, seed, "entry", style, gather);
  return { outgoing, incoming, order };
}

// A wrapped label has one start even if its spans overlap different sources.
// Propagate delays through the chosen order after the actual release.
// An absent entry is still waiting for a release.
function openings(
  order: Sequence["order"],
  fronts: Fronts,
): ReadonlyMap<string, number> {
  const starts = new Map<string, number>();
  let delay = 0;
  for (const { group, beat, overlaps } of order) {
    for (const i of overlaps) {
      const at = fronts[i]!.clearedAt;
      if (at === undefined) return starts;
      delay = Math.max(delay, at - beat);
    }
    starts.set(group, seconds(beat + delay));
  }
  return starts;
}

// Each press supplies its own support motion and fracture front.
interface Front {
  readonly rail: Rail;
  readonly radius?: number;
  readonly clearedAt?: number;
}
const unloaded: Front = { rail: still };
type Fronts = readonly Front[];
function press(
  { start, action }: Departure,
  before: Front,
  now: number,
): Front {
  if (before.clearedAt !== undefined || now < start) return before;
  // A stroke and a surface both end on a tick. Summing their
  // durations with the launch time can round past that tick.
  const elapsed = seconds(now - start);
  if (action.kind === "surface")
    return elapsed >= seconds(duration[action.surface.effect].clear)
      ? { rail: still, clearedAt: now }
      : before;
  if (before.radius === undefined) {
    const displacement = action.travel * Math.min(1, elapsed / stroke) ** 3;
    const velocity = (displacement - before.rail.displacement) / dt;
    if (displacement < action.travel)
      return {
        rail: { displacement, speed: velocity },
      };
    return {
      radius: 0,
      clearedAt: action.radius === 0 ? now : undefined,
      rail: { displacement, speed: -0.45 * velocity },
    };
  }
  const radius = before.radius + wave * dt;
  return {
    radius,
    clearedAt: radius >= action.radius ? now : undefined,
    rail: rebound(before.rail, dt),
  };
}

export interface ShatterFrame {
  time: number;
  outgoing: readonly VisibleSegment[];
  incoming: readonly VisibleSegment[];
  clearance: ReadonlyArray<number | undefined>;
  idle: boolean;
}
type Sequence = ReturnType<typeof schedule>;
type Air = ReturnType<typeof air>;
type Wind = ReturnType<Air>;
interface PopulationState {
  readonly outgoing: readonly Population[];
  readonly incoming: readonly Population[];
}
function initial({ action }: Plan<Source | Destination>): Population {
  return {
    rail: still,
    pieces:
      action.kind === "surface"
        ? []
        : action.grains.map((p) =>
            stationary(
              p.rest,
              action.kind === "gather" ? "waiting" : "attached",
            ),
          ),
  };
}
function register(
  field: Air,
  population: Population,
  { action }: Plan<Source | Destination>,
) {
  if (action.kind === "surface") return [];
  return population.pieces.map((p, i) =>
    p.phase === "free" || p.phase === "approaching"
      ? field(p, action.grains[i]!.mass)
      : undefined,
  );
}
type WindAt = ReadonlyArray<Wind | undefined>;

function scatter(
  prev: Population,
  action: Source,
  front: Front,
  wind: WindAt,
  now: number,
): Population {
  const rail = front.rail;
  const pieces = prev.pieces.map((p, i): Ink => {
    const fragment = action.grains[i]!;
    if (p.phase === "removed") return p;
    if (p.phase === "free") {
      if (now - p.since >= debrisSeconds)
        return { ...p, phase: "removed", since: now };
      return fly(p, fragment, wind[i]!, prev.rail, rail, gravity, dt, now);
    }
    const attached = carried(p, fragment.rest, rail);
    if (front.radius === undefined || front.radius < fragment.distance)
      return attached;
    const { x, y, spin } = fragment.impulse;
    return {
      ...attached,
      phase: "free",
      since: now,
      spin,
      velocity: { x, y: rail.speed + y },
    };
  });
  return { pieces, rail };
}
function attract(
  prev: Population,
  action: Destination,
  start: number,
  wind: WindAt,
  now: number,
): Population {
  if (prev.capturedAt !== undefined && prev.rail === still) return prev;
  let rail = rebound(prev.rail, dt);
  let mass = action.mass,
    impulse = 0;
  let complete = true;
  const pieces = prev.pieces.map((p, i): Ink => {
    const grain = action.grains[i]!;
    if (p.phase === "waiting") {
      complete = false;
      return now - start >= grain.delay
        ? { ...grain.initial, phase: "approaching", since: now }
        : p;
    }
    const next =
      p.phase === "attached"
        ? p
        : fly(p, grain, wind[i]!, prev.rail, rail, gravity, dt, now);
    if (next.phase === "attached") {
      mass += grain.mass;
      if (p.phase !== "attached")
        impulse += grain.mass * (next.velocity.y - rail.speed);
    } else complete = false;
    return next;
  });
  if (impulse) rail = { ...rail, speed: rail.speed + impulse / mass };
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i]!;
    if (p.phase === "attached")
      pieces[i] = carried(p, action.grains[i]!.rest, rail);
  }
  return {
    pieces,
    rail,
    capturedAt: complete ? (prev.capturedAt ?? now) : undefined,
  };
}

// A returned frame can outlive the flight and cannot modify later poses.
function copy(p: Ink): Ink {
  const pose = { ...p, velocity: { ...p.velocity } };
  if (p.phase === "attached" && p.landing)
    return { ...pose, phase: "attached", landing: { ...p.landing } };
  return pose;
}
function frame(
  sequence: Sequence,
  state: PopulationState,
  fronts: Fronts,
  starts: ReadonlyMap<string, number>,
  settled: boolean,
  time: number,
): ShatterFrame {
  const landed = new Map<string, number>();
  sequence.incoming.forEach(({ action, group }, i) => {
    if (action.kind === "gather")
      landed.set(
        group,
        Math.max(
          landed.get(group) ?? 0,
          state.incoming[i]!.capturedAt ?? Infinity,
        ),
      );
  });
  const since = (start: number) => seconds(time - start);
  function letters(
    part: Plan<Source | Destination>,
    elapsed: number,
    phase: Phase,
  ) {
    const { action, group, scramble } = part;
    if (!scramble) return;
    if (phase === "exit") {
      if (action.kind === "surface" && elapsed >= action.duration) return;
      return lettering(elapsed, elapsed, phase);
    }
    const age =
      action.kind === "surface"
        ? action.surface.effect === "scramble"
          ? elapsed
          : seconds(elapsed - action.duration)
        : since(landed.get(group)!);
    return lettering(elapsed, age, phase);
  }

  function visible(
    part: Plan<Source | Destination>,
    body: Population,
    phase: Phase,
    start: number | undefined,
  ): VisibleSegment {
    const { action, scramble } = part;
    const elapsed = start === undefined ? undefined : since(start);
    const lettering =
      elapsed === undefined ? undefined : letters(part, elapsed, phase);
    if (action.kind === "surface") {
      return {
        ...action.surface,
        progress: elapsed === undefined ? -1 : elapsed / action.duration,
        scramble,
        lettering,
      };
    }
    return {
      kind: "physical",
      pieces: body.pieces.map(copy),
      displacement: body.rail.displacement,
      capturedAt: body.capturedAt,
      strain:
        action.kind === "break"
          ? Math.min(1, Math.max(0, body.rail.displacement / action.travel))
          : 0,
      scramble,
      lettering,
    };
  }
  const done =
    settled &&
    sequence.outgoing.every(
      ({ action, start }) =>
        action.kind !== "surface" || since(start) >= action.duration,
    ) &&
    sequence.incoming.every((part) => {
      const { action } = part;
      const start = starts.get(part.group);
      if (start === undefined || time < start) return false;
      const elapsed = since(start);
      if (letters(part, elapsed, "entry")) return false;
      return action.kind !== "surface" || elapsed >= action.duration;
    });
  return {
    time,
    idle: done,
    clearance: fronts.map((f) => f.clearedAt),
    outgoing: sequence.outgoing.map((part, i) =>
      visible(part, state.outgoing[i]!, "exit", part.start),
    ),
    incoming: sequence.incoming.map((part, i) =>
      visible(part, state.incoming[i]!, "entry", starts.get(part.group)),
    ),
  };
}

function atRest(state: PopulationState) {
  return (
    state.outgoing.every((s) => s.pieces.every((p) => p.phase === "removed")) &&
    state.incoming.every(
      (s) =>
        s.pieces.length === 0 ||
        (s.capturedAt !== undefined && s.rail === still),
    )
  );
}

function advance(
  { outgoing, incoming }: Sequence,
  prior: PopulationState,
  fronts: Fronts,
  starts: ReadonlyMap<string, number>,
  now: number,
): PopulationState {
  // Both populations exchange momentum from the same previous poses.
  const field = air();
  const escape = outgoing.map((plan, i) =>
    register(field, prior.outgoing[i]!, plan),
  );
  const pickup = incoming.map((plan, i) =>
    register(field, prior.incoming[i]!, plan),
  );
  return {
    outgoing: outgoing.map(({ action, start }, i) => {
      const prev = prior.outgoing[i]!;
      return action.kind === "break" && now >= start
        ? scatter(prev, action, fronts[i]!, escape[i]!, now)
        : prev;
    }),
    incoming: incoming.map(({ action, group }, i) => {
      const start = starts.get(group);
      const prev = prior.incoming[i]!;
      return action.kind === "gather" && start !== undefined && now >= start
        ? attract(prev, action, start, pickup[i]!, now)
        : prev;
    }),
  };
}

// Sample the last complete interval strictly before the host timestamp.
// Quantize the absolute time once so repeated and dropped draws can't
// change the number of steps. At 25 ms we show tick 2, at 25.001 ms tick 3.
function completedTicks(elapsed: number) {
  const micros = Math.floor(elapsed * 1e6);
  if (!Number.isSafeInteger(micros) || micros < 0)
    throw RangeError("Expected a nonnegative elapsed time");
  return Math.max(0, Math.ceil((micros * frequency) / 1e6) - 1);
}

function playback(sequence: Sequence) {
  let tick = 0;
  let fronts: Fronts = sequence.outgoing.map(() => unloaded);
  let starts = openings(sequence.order, fronts);
  let state: PopulationState = {
    outgoing: sequence.outgoing.map(initial),
    incoming: sequence.incoming.map(initial),
  };
  let settled = atRest(state);
  let pressing = fronts.length > 0;

  return (elapsed: number) => {
    const target = completedTicks(elapsed);
    if (target < tick) throw RangeError("Shatter cannot play backwards");
    while (tick < target && (pressing || !settled)) {
      const now = ++tick * dt;
      // A newly cleared footprint can launch arrivals on this very tick.
      if (pressing) {
        fronts = sequence.outgoing.map((plan, i) =>
          press(plan, fronts[i]!, now),
        );
        starts = openings(sequence.order, fronts);
        pressing = fronts.some((front) => front.clearedAt === undefined);
      }
      if (!settled) {
        state = advance(sequence, state, fronts, starts, now);
        settled = atRest(state);
      }
    }
    // Letters and surface effects can continue after the last physical step.
    tick = target;
    return frame(sequence, state, fronts, starts, settled, tick * dt);
  };
}

export function shatterMotion(
  source: Layout,
  next: Layout,
  seed: number,
  style: ShatterStyle = { exit: "shatter", entry: "assemble" },
) {
  let sample: ReturnType<typeof playback> | undefined = playback(
    schedule(source, next, seed, style),
  );
  return {
    sample(elapsed: number) {
      if (!sample) throw Error("Shatter playback has ended");
      return sample(elapsed);
    },
    dispose() {
      sample = undefined;
    },
  };
}
export function glow(mass: number, age: number, piece: Ink) {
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
