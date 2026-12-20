import { EASES } from "@promptctl/rich-js";
import { keyedSeed, mixSeed, seedIndex } from "../utils/seed.js";
import {
  center,
  type Picture,
  type Point,
  type Rect,
  type Units,
} from "./picture.js";
import {
  changingSections,
  nearestGap,
  intersection,
  neighbours,
  type Section,
  type Replacement,
} from "./sections.js";

// All times are elapsed animation milliseconds. An exit ends at clearance,
// an entrance ends after the landing has settled. Both can leave hot material.
interface Beat {
  readonly start: number;
  readonly impact: number;
  readonly end: number;
}

export interface Cue extends Beat {
  readonly kind: "exit" | "enter";
  readonly section: Section;
  readonly origin: Point;
  readonly seed: number;
  readonly fromRate: number;
  readonly toRate: number;
}

// [LAW:one-source-of-truth] Each cue carries the strike's origin; an empty
// plan has no strike and no cue to carry one.
export interface Choreography {
  readonly duration: number;
  readonly held: readonly Section[];
  readonly cues: readonly Cue[];
}

// [LAW:no-ambient-temporal-coupling] Each choice is a function of the
// event, the placement and its purpose, so whether one draw is taken never
// shifts another.
function pick(seed: number, purpose: string, low: number, high: number) {
  return low + seedIndex(keyedSeed(seed, purpose), high - low + 1);
}
function sectionSeed(seed: number, section: Section) {
  return mixSeed(section.key === null ? seed : keyedSeed(seed, section.key));
}

// [LAW:one-source-of-truth] Work backwards from the shortest performance.
// Even the last possible blocker leaves time for a gap, landing and cooling.
const durationMin = 2500;
export const coolingMs = 1000;
const approachMax = 610;
const latestStart = durationMin - coolingMs - approachMax;
const windupMax = 245;
const breakMin = 50,
  breakMax = 100;
const gapMin = 20,
  gapMax = 120;
const waveSpan = latestStart - windupMax - breakMax - gapMax;
const overlap = 16;
// [LAW:one-source-of-truth] The final independent break must accommodate
// the last blocker, the same gap as any other arrival, and visible overlap.
const tail = breakMax - breakMin - gapMin - overlap;
if (tail < 0)
  throw new Error("Rupture timing cannot fit both clearance and overlap");
const gapAfter = (seed: number) => pick(seed, "gap", gapMin, gapMax);

// [LAW:one-type-per-behavior] Both directions use the same integrated
// speed ramp, mirrored: an exit accelerates and eases in, an entrance
// decelerates and eases out. An exit's solid paint shows before its cue,
// an entrance's after it.
const motion: Record<
  Cue["kind"],
  {
    readonly from: number;
    readonly to: number;
    readonly ease: (t: number) => number;
    readonly before: ReadonlyArray<"waiting">;
    readonly after: ReadonlyArray<"settled">;
  }
> = {
  exit: {
    from: 0.7,
    to: 1,
    ease: EASES["ease-in"],
    before: ["waiting"],
    after: [],
  },
  enter: {
    from: 1,
    to: 0.7,
    ease: EASES["ease-out"],
    before: [],
    after: ["settled"],
  },
};

function distance({ x, y }: Point, section: Section) {
  return nearestGap([{ x, y, w: 0, h: 0 }], section);
}

// [LAW:domain-language] Distance from a single physical impact sets the
// beat. Neighbours can travel together, without changing the strike itself.
function wave(
  sections: Section[],
  origin: Point,
  span: number,
  seed: number,
  offset = 0,
) {
  const ordered = sections
    .map((section) => ({
      section,
      d: Math.max(0, distance(origin, section) - offset),
    }))
    .sort((a, b) => a.d - b.d);
  const groups: Array<{ members: [Section, ...Section[]]; d: number }> = [];
  for (const { section, d } of ordered) {
    const prev = groups.at(-1);
    if (
      prev &&
      prev.members.length === 1 &&
      prev.d > 0 &&
      neighbours(prev.members[0], section) &&
      pick(sectionSeed(seed, section), "group", 0, 1)
    ) {
      prev.members.push(section);
    } else groups.push({ members: [section], d });
  }
  const radius = groups.at(-1)?.d ?? 0;
  return groups.map(({ members, d }) => ({
    seed: sectionSeed(seed, members[0]),
    members,
    // Keep a positive distance distinct from the strike on very long rows.
    delay: d ? Math.ceil(span * (d / radius)) : 0,
  }));
}

// [LAW:no-ambient-temporal-coupling] Each side changes speed across its
// own active interval. Compute rates once, independently of frame delivery.
function cuePace(kind: Cue["kind"], seed: number, first: number, last: number) {
  const rate = (ms: number) => {
    const t = (ms - first) / (last - first);
    const { from, to } = motion[kind];
    return from + (to - from) * t;
  };
  return (section: Section, beat: Beat, origin: Point): Cue => ({
    ...beat,
    kind,
    section,
    origin,
    seed: sectionSeed(seed, section),
    fromRate: rate(beat.start),
    toRate: rate(beat.end),
  });
}

function cues(
  kind: Cue["kind"],
  beats: Map<Section, Beat>,
  seed: number,
  origin: Point,
): Cue[] {
  const times = [...beats.values()];
  const paced = cuePace(
    kind,
    seed,
    Math.min(...times.map((b) => b.start)),
    Math.max(...times.map((b) => b.end)),
  );
  return [...beats].map(([section, beat]) => paced(section, beat, origin));
}

// [LAW:domain-language] Startup has no departing paint to clear. Every
// section starts showing ink at once, with the supplied order
// setting when each label settles. Terminal clients can drop blank lines.
export function assemble(sections: readonly Section[], seed: number) {
  // Keep the first label moving for about half a second, then spread
  // the remaining settles across a second interval of fixed length.
  const firstSettleMs = 540;
  const staggerMs = 760;
  const finalIndex = Math.max(0, sections.length - 1);
  const at = (index: number): Beat => {
    const end = firstSettleMs + (staggerMs * index) / Math.max(1, finalIndex);
    return { start: 0, impact: end, end };
  };
  const beats = new Map(
    sections.map((section, index) => [section.key, at(index)]),
  );
  const last = at(finalIndex);
  const enter = cuePace("enter", seed, 0, last.end);
  // [LAW:no-ambient-temporal-coupling] A label that fits during startup
  // joins its last beat. A fresh reading cannot move the original deadline.
  return (current: readonly Section[]): Choreography => ({
    held: [],
    duration: last.end,
    cues: current.map((section) =>
      // Startup has no shared strike. Each section seats on its own first span.
      enter(section, beats.get(section.key) ?? last, center(section.boxes[0]!)),
    ),
  });
}

// [LAW:composability] A tap on a settled label can excite its neighbours
// without replacing any material. Its first sample can be at rest even
// though the response is still to come. Keep the cue for that full beat.
export function tap(
  sections: readonly Section[],
  target: Section,
  seed: number,
  duration: number,
): Choreography {
  const enter = cuePace("enter", seed, 0, duration);
  return {
    held: sections.filter((s) => s !== target),
    duration,
    cues: [
      enter(
        target,
        { start: 0, impact: 0, end: duration },
        center(target.boxes[0]!),
      ),
    ],
  };
}

// [LAW:one-source-of-truth] Each intersection gives both a clearance
// dependency and a candidate point of impact. A very wide surface can cover
// many labels. Its whole width must clear, but the strike is still local.
function strike(outgoing: Section[], incoming: Section[], seed: number) {
  const choose = <T>(name: string, items: readonly T[]) =>
    items[pick(seed, name, 0, items.length - 1)]!;
  const blockers = new Map<Section, Map<Section, Readonly<Rect>>>();
  for (const next of incoming) {
    const under = new Map<Section, Readonly<Rect>>();
    for (const old of outgoing) {
      const box = intersection(next, old);
      if (box) under.set(old, box);
    }
    blockers.set(next, under);
  }

  // [LAW:domain-language] A partial overlap admits interleaving. Only
  // a full cover needs the whole old bar to leave before any arrival.
  const open = incoming.filter((s) => blockers.get(s)!.size < outgoing.length);
  const contacts = (open.length ? open : incoming).filter(
    (s) => blockers.get(s)!.size > 0,
  );
  const target = contacts.length ? choose("target", contacts) : undefined;
  const first = target
    ? blockers.get(target)!
    : new Map<Section, Readonly<Rect>>();
  const sites = first.size
    ? [...first.values()]
    : choose("strike", outgoing.length ? outgoing : incoming).boxes;
  const centres = sites.map(center);
  // [LAW:domain-language] Start where the wave can reach an independent
  // section last. Otherwise a strike beside the only free end would force
  // most of a wide label's neighbours to break in the same display frame.
  const outside = outgoing.filter((s) => !first.has(s));
  const reach = centres.map((point) => {
    // A lone blocker clears at the strike. Only a group of blockers
    // can force the independent section to break too soon.
    if (!outside.length || first.size < 2) return 1;
    const farthest = (parts: Iterable<Section>) => {
      let radius = 0;
      for (const s of parts) radius = Math.max(radius, distance(point, s));
      return radius;
    };
    const free = farthest(outside);
    const covered = farthest(first.keys());
    return free >= covered ? 1 : free / covered;
  });
  const best = Math.max(...reach);
  const origin = choose(
    "origin",
    centres.filter((_, i) => reach[i] === best),
  );
  // When the two bars are disjoint the impact is on the departing bar.
  // The nearest vacant slot is then the first possible entrance.
  const offset =
    !target && open.length
      ? Math.min(...open.map((s) => distance(origin, s)))
      : 0;
  return {
    origin,
    blockers,
    offset,
    first,
  };
}

// [LAW:types-are-the-program] Omit replace for a full switch, even between
// identical labels. A set specifies which stationary placements to replay.
// Added, removed and displaced paint always participates.
export function choreograph<U extends Units>(
  before: Picture<U>,
  after: Picture<NoInfer<U>>,
  seed: number,
  replace: Replacement = "all",
): Choreography {
  const { outgoing, incoming, held } = changingSections(before, after, replace);
  if (!outgoing.length && !incoming.length)
    return { duration: 0, held, cues: [] };
  const { origin, blockers, offset, first } = strike(outgoing, incoming, seed);
  const duration = pick(seed, "duration", durationMin, 3000);
  const exits = new Map<Section, Beat>();
  const entrances = new Map<Section, Beat>();
  const windup = pick(seed, "windup", 185, windupMax);
  const departures = wave(outgoing, origin, waveSpan, seed);
  const independent = departures.findLast((g) =>
    g.members.some((s) => !first.has(s)),
  );
  const blocked = departures.findLast((g) =>
    g.members.some((s) => first.has(s)),
  );

  // [LAW:single-enforcer] A wrapped arrival can cover both ends of the
  // bar. Its final blocker may strike AFTER the last independent exit.
  // Compress just that tail so even the shortest break, gap and overlap
  // fit in the independent section's longest break. Keep distance order.
  function impact(delay: number) {
    if (!independent || !blocked || independent.delay >= waveSpan - tail)
      return windup + delay;
    const hinge = independent.delay;
    const scaled =
      delay < hinge
        ? ((waveSpan - tail) * delay) / hinge
        : waveSpan - (tail * (waveSpan - delay)) / (waveSpan - hinge);
    return windup + Math.round(scaled);
  }
  const opening =
    independent && blocked
      ? impact(independent.delay) + breakMax - overlap
      : Infinity;
  const gap = outgoing.length
    ? Math.min(
        gapAfter(seed),
        opening - (blocked ? impact(blocked.delay) + breakMin : 0),
      )
    : 0;
  for (const group of departures) {
    const hit = impact(group.delay);
    const start =
      group.delay === 0 ? 0 : hit - pick(group.seed, "stress", 165, windup);
    const end = hit + pick(group.seed, "rupture", 55, 75);
    for (const section of group.members) {
      const release = first.has(section)
        ? Math.min(end, opening - gap)
        : group === independent && blocked
          ? hit + breakMax
          : end;
      exits.set(section, { start, impact: hit, end: release });
    }
  }

  // Each group waits for every solid it covers. Later groups can still
  // arrive first when an earlier one has extra blockers on another row.
  const clearance = (under: Iterable<Section>) => {
    let clear = 0;
    for (const old of under) clear = Math.max(clear, exits.get(old)!.end);
    return clear;
  };
  const firstClear = clearance(first.keys());
  const startAt = firstClear + gap;
  for (const group of wave(
    incoming,
    origin,
    latestStart - startAt,
    ~seed,
    offset,
  )) {
    const clear = Math.max(
      ...group.members.map((s) => clearance(blockers.get(s)!.keys())),
    );
    const start = Math.max(
      startAt + group.delay,
      clear > firstClear ? clear + gapAfter(group.seed) : 0,
    );
    const end = start + pick(group.seed, "gather", 510, approachMax);
    const impact = end - pick(group.seed, "lock", 50, 85);
    for (const section of group.members)
      entrances.set(section, { start, impact, end });
  }
  // Entrances (here and in their wave) draw from the complement of the seed,
  // so an arrival's jitter is not a copy of the exit it replaces.
  return {
    duration,
    held,
    cues: [
      ...cues("exit", exits, seed, origin),
      ...cues("enter", entrances, ~seed, origin),
    ],
  };
}

// [LAW:one-source-of-truth] An accepted switch assigns its beats once.
// A new reading can change which glyphs occupy a placement or add a
// placement at the last beat. Neither one starts the wave over.
export function refitEntrances(
  original: Choreography,
  incoming: readonly Section[],
  held: readonly Section[],
): Choreography {
  const departures = original.cues.filter((c) => c.kind === "exit");
  const beats = new Map(
    original.cues
      .filter((c) => c.kind === "enter")
      .map((c) => [c.section.key, c]),
  );
  let last: Cue | undefined;
  for (const cue of beats.values()) if (!last || cue.end > last.end) last = cue;
  if (!last)
    return { ...original, cues: departures, held: [...held, ...incoming] };
  const fallback = last;
  const arrivals = incoming.map((section) => {
    const beat = beats.get(section.key) ?? {
      ...fallback,
      seed: sectionSeed(fallback.seed, section),
    };
    // Reflow can put a word across a departing span that did not block
    // it before. Keep its landing time and shorten only the approach.
    let start = beat.start;
    for (const old of departures)
      if (old.end > start && intersection(old.section, section))
        start = old.end;
    return { ...beat, section, start };
  });
  return { ...original, cues: [...departures, ...arrivals], held };
}

export type Solid =
  | { readonly phase: "waiting" | "settled"; readonly section: Section }
  | {
      readonly phase: "moving";
      readonly section: Section;
      readonly cue: Cue;
      readonly progress: number;
    };

// Integrate the linear speed ramp, normalized to keep both boundaries fixed.
// A sharp rupture or lock can use the raw time relative to cue.impact.
function moving(cue: Cue, elapsed: number): Solid {
  const { start, end, fromRate, toRate } = cue;
  const linear = (elapsed - start) / (end - start);
  const travel =
    (linear * (2 * fromRate + (toRate - fromRate) * linear)) /
    (fromRate + toRate);
  const { ease } = motion[cue.kind];
  return {
    phase: "moving",
    section: cue.section,
    cue,
    progress: ease(travel),
  };
}

// [LAW:single-enforcer] Half-open motion intervals. Once a solid leaves it
// can only contribute to the aftermath, never to paint or hit testing.
export function sample(plan: Choreography, elapsed: number) {
  const solids: Solid[] = plan.held.map((section) => ({
    phase: "settled",
    section,
  }));
  const aftermath: Array<{ cue: Cue; age: number }> = [];
  // [LAW:one-source-of-truth] A pause ends at the next cue. Cooling
  // belongs to the material, so it cannot wake a glyph-only animation.
  let nextSolid = Infinity;
  for (const cue of plan.cues) {
    if (elapsed >= cue.impact && elapsed < plan.duration)
      aftermath.push({ cue, age: elapsed - cue.impact });
    const { section } = cue;
    if (elapsed < cue.start) {
      nextSolid = Math.min(nextSolid, cue.start);
      for (const phase of motion[cue.kind].before)
        solids.push({ phase, section });
    } else if (elapsed < cue.end) {
      nextSolid = elapsed;
      solids.push(moving(cue, elapsed));
    } else
      for (const phase of motion[cue.kind].after)
        solids.push({ phase, section });
  }
  return { solids, aftermath, nextSolid };
}
