import { EASES } from "@promptctl/rich-js";
import { keyedSeed, mixSeed } from "../utils/seed.js";
import type { MeasuredBar, Rect } from "./picture.js";
import {
  changingSections,
  intersection,
  neighbours,
  type Section,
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
  readonly seed: number;
  readonly fromRate: number;
  readonly toRate: number;
}

export interface Choreography {
  readonly duration: number;
  readonly origin?: Point;
  readonly held: readonly Section[];
  readonly cues: readonly Cue[];
}

type PickInt = (low: number, high: number) => number;
interface Point {
  readonly x: number;
  readonly y: number;
}

function distance({ x, y }: Point, section: Section) {
  let nearest = Infinity;
  for (const b of section.boxes)
    nearest = Math.min(
      nearest,
      Math.hypot(
        Math.max(b.x - x, 0, x - b.x - b.w),
        Math.max(b.y - y, 0, y - b.y - b.h),
      ),
    );
  return nearest;
}

// [LAW:domain-language] Distance from a single physical impact sets the
// beat. Neighbours can travel together, without changing the strike itself.
function wave(
  sections: Section[],
  origin: Point,
  span: number,
  pick: PickInt,
  offset = 0,
) {
  const ordered = sections
    .map((section) => ({
      section,
      d: Math.max(0, distance(origin, section) - offset),
    }))
    .sort((a, b) => a.d - b.d);
  const groups: Array<{ members: Section[]; d: number }> = [];
  for (const { section, d } of ordered) {
    const prev = groups.at(-1);
    if (
      prev &&
      prev.members.length === 1 &&
      prev.d > 0 &&
      neighbours(prev.members[0]!, section) &&
      pick(0, 1)
    ) {
      prev.members.push(section);
    } else groups.push({ members: [section], d });
  }
  return groups.map(({ members, d }) => ({
    members,
    // Keep a positive distance distinct from the strike on very long rows.
    delay: d ? Math.ceil(span * (d / groups.at(-1)!.d)) : 0,
  }));
}

// [LAW:no-ambient-temporal-coupling] Each side changes speed across its
// own active interval. Compute rates once, independently of frame delivery.
function cues(
  kind: Cue["kind"],
  beats: Map<Section, Beat>,
  seed: number,
): Cue[] {
  const times = [...beats.values()];
  const first = Math.min(...times.map((b) => b.start));
  const last = Math.max(...times.map((b) => b.end));
  const rate = (ms: number) => {
    const t = (ms - first) / (last - first);
    return kind === "exit" ? 0.7 + 0.3 * t : 1 - 0.3 * t;
  };
  return [...beats].map(([section, beat]) => ({
    ...beat,
    kind,
    section,
    seed: mixSeed(section.key === null ? seed : keyedSeed(seed, section.key)),
    fromRate: rate(beat.start),
    toRate: rate(beat.end),
  }));
}

// [LAW:one-source-of-truth] Each intersection gives both a clearance
// dependency and a candidate point of impact. A very wide surface can cover
// many labels. Its whole width must clear, but the strike is still local.
function strike(outgoing: Section[], incoming: Section[], pick: PickInt) {
  const choose = <T>(items: readonly T[]) => items[pick(0, items.length - 1)]!;
  const blockers = new Map<Section, Map<Section, Readonly<Rect>>>();
  for (const next of incoming) {
    const under = new Map<Section, Readonly<Rect>>();
    for (const old of outgoing) {
      const box = intersection(next, old);
      if (box) under.set(old, box);
    }
    blockers.set(next, under);
  }

  const open = incoming.filter((s) => blockers.get(s)!.size < outgoing.length);
  const contacts = (open.length ? open : incoming).filter(
    (s) => blockers.get(s)!.size > 0,
  );
  const target = contacts.length ? choose(contacts) : undefined;
  const under = target && blockers.get(target);
  const first = under ? [...under.keys()] : [];
  const sites = under
    ? [...under.values()]
    : choose(outgoing.length ? outgoing : incoming).boxes;
  const centres = sites.map((b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 }));
  // [LAW:domain-language] Start where the wave can reach an independent
  // section last. Otherwise a strike beside the only free end would force
  // most of a wide label's neighbours to break in the same display frame.
  const outside = outgoing.filter((s) => !under?.has(s));
  const reach = centres.map((point) => {
    if (!outside.length || first.length < 2) return 1;
    const farthest = (parts: Section[]) =>
      Math.max(...parts.map((s) => distance(point, s)));
    const free = farthest(outside);
    const covered = farthest(first);
    return free >= covered ? 1 : free / covered;
  });
  const best = Math.max(...reach);
  const origin = choose(centres.filter((_, i) => reach[i] === best));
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
export function choreograph(
  before: MeasuredBar,
  after: MeasuredBar,
  seed: number,
  replace?: ReadonlySet<string>,
): Choreography {
  const { outgoing, incoming, held } = changingSections(before, after, replace);
  if (!outgoing.length && !incoming.length)
    return { duration: 0, held, cues: [] };
  let draw = seed;
  const pick: PickInt = (lo, hi) => lo + (mixSeed(++draw) % (hi - lo + 1));
  const { origin, blockers, offset, first } = strike(outgoing, incoming, pick);
  const duration = pick(2500, 3000);
  const exits = new Map<Section, Beat>();
  const entrances = new Map<Section, Beat>();

  // [LAW:one-source-of-truth] All exits ride one wave. A wrapped landing
  // can cover both ends of the bar and leave only the middle independent.
  // In that case keep the impact order, then let the middle take longer to
  // break. The last 10ms of impacts + 50ms break + 20ms gap fit within its
  // 100ms release, so arrival and departure still overlap.
  const windup = pick(185, 245);
  const span = 410;
  const departures = wave(outgoing, origin, span, pick);
  const independent = departures.findLast((g) =>
    g.members.some((s) => !first.includes(s)),
  );
  const blocked = departures.findLast((g) =>
    g.members.some((s) => first.includes(s)),
  );
  const tight =
    independent && blocked && independent.delay - blocked.delay < 180;
  function impactDelay(delay: number) {
    if (!tight || independent.delay === span || delay === 0) return delay;
    const at = independent.delay;
    return Math.round(
      delay <= at
        ? ((span - 10) * delay) / at
        : span - (10 * (span - delay)) / (span - at),
    );
  }
  for (const { members, delay } of departures) {
    const impact = windup + impactDelay(delay);
    const start = delay === 0 ? 0 : impact - pick(165, windup);
    const rupture = pick(55, 75);
    for (const section of members) {
      const end =
        impact + (tight ? (first.includes(section) ? 50 : 100) : rupture);
      exits.set(section, { start, impact, end });
    }
  }

  // [LAW:single-enforcer] Reserve a gap after the last underlying exit.
  // Travel outward from the first opening. Even the latest clearance plus
  // its gap and 610ms entrance leave at least a second to cool.
  const clearance = (sections: Section[]) => {
    let clear = 0;
    for (const section of sections)
      for (const old of blockers.get(section)!.keys())
        clear = Math.max(clear, exits.get(old)!.end);
    return clear;
  };
  const firstClear = Math.max(0, ...first.map((s) => exits.get(s)!.end));
  const startAt =
    firstClear + (tight ? 20 : outgoing.length ? pick(40, 120) : 0);
  for (const { members, delay } of wave(
    incoming,
    origin,
    850 - startAt,
    pick,
    offset,
  )) {
    const clear = clearance(members);
    const start = Math.max(
      startAt + delay,
      clear > firstClear ? clear + pick(40, 120) : 0,
    );
    const end = start + pick(510, 610);
    const impact = end - pick(50, 85);
    for (const section of members)
      entrances.set(section, { start, impact, end });
  }
  return {
    duration,
    origin,
    held,
    cues: [...cues("exit", exits, seed), ...cues("enter", entrances, ~seed)],
  };
}

export type Solid =
  | { readonly phase: "waiting" | "settled"; readonly section: Section }
  | {
      readonly phase: "moving";
      readonly section: Section;
      readonly cue: Cue;
      readonly linear: number;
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
  const ease = EASES[cue.kind === "exit" ? "ease-in" : "ease-out"];
  return {
    phase: "moving",
    section: cue.section,
    cue,
    linear,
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
  for (const cue of plan.cues) {
    if (elapsed >= cue.impact && elapsed < plan.duration)
      aftermath.push({ cue, age: elapsed - cue.impact });
    if (elapsed < cue.start) {
      if (cue.kind === "exit")
        solids.push({ phase: "waiting", section: cue.section });
    } else if (elapsed < cue.end) {
      solids.push(moving(cue, elapsed));
    } else if (cue.kind === "enter") {
      solids.push({ phase: "settled", section: cue.section });
    }
  }
  return { solids, aftermath };
}
