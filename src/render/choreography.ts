import { EASES } from "@promptctl/rich-js";
import { keyedSeed, mixSeed } from "../utils/seed.js";
import type { MeasuredBar } from "./picture.js";
import {
  changingSections,
  intersects,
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
  readonly held: readonly Section[];
  readonly exits: readonly Cue[];
  readonly entrances: readonly Cue[];
}

type PickInt = (low: number, high: number) => number;

function distance(origin: Section, section: Section) {
  if (intersects(origin, section)) return 0;
  let nearest = Infinity;
  for (const a of origin.boxes)
    for (const b of section.boxes)
      nearest = Math.min(
        nearest,
        Math.hypot(
          a.x + a.w / 2 - (b.x + b.w / 2),
          a.y + a.h / 2 - (b.y + b.h / 2),
        ),
      );
  return nearest;
}

// [LAW:domain-language] The strike travels outward at a constant speed.
// Neighbours can share a beat, but never pull a later wave into the strike.
function wave(
  sections: Section[],
  origin: Section,
  span: number,
  pick: PickInt,
) {
  const ordered = sections
    .map((section) => ({ section, d: distance(origin, section) }))
    .sort((a, b) => a.d - b.d);
  const groups: Array<{ members: Section[]; d: number }> = [];
  for (const { section, d } of ordered) {
    const previous = groups.at(-1);
    if (
      previous &&
      previous.members.length === 1 &&
      previous.d > ordered[0]!.d &&
      neighbours(previous.members[0]!, section) &&
      pick(0, 1)
    ) {
      previous.members.push(section);
    } else {
      groups.push({ members: [section], d });
    }
  }
  return groups.map(({ members, d }) => {
    const first = groups[0]!.d;
    const range = groups.at(-1)!.d - first;
    return {
      members,
      delay: range ? Math.round((span * (d - first)) / range) : 0,
    };
  });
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
    seed: mixSeed(keyedSeed(seed, section.key)),
    fromRate: rate(beat.start),
    toRate: rate(beat.end),
  }));
}

export function choreograph(
  before: MeasuredBar,
  after: MeasuredBar,
  seed: number,
  replace?: ReadonlySet<string>,
): Choreography {
  const { outgoing, incoming, held } = changingSections(before, after, replace);
  if (!outgoing.length && !incoming.length)
    return { duration: 0, held, exits: [], entrances: [] };

  let draw = seed;
  const pick: PickInt = (lo, hi) => lo + (mixSeed(++draw) % (hi - lo + 1));
  const blockers = new Map(
    incoming.map((section) => [
      section,
      outgoing.filter((old) => intersects(section, old)),
    ]),
  );

  // Pick somewhere that can open before the entire bar clears. Its blockers
  // are at distance zero. At least one independent exit then starts later.
  const openings = incoming.filter(
    (s) => blockers.get(s)!.length < outgoing.length,
  );
  const origins = openings.length
    ? openings
    : outgoing.length
      ? outgoing
      : incoming;
  const origin = origins[pick(0, origins.length - 1)]!;
  const duration = pick(2500, 3000);
  const exits = new Map<Section, Beat>();
  const entrances = new Map<Section, Beat>();

  // The last exit starts its rupture by 655ms, clears within 75ms, and
  // leaves up to 120ms of air. Even a 610ms entrance leaves 1s to cool.
  const first = pick(185, 245);
  for (const { members, delay } of wave(outgoing, origin, 410, pick)) {
    const impact = first + delay;
    const start = delay === 0 ? 0 : impact - pick(165, first);
    const end = impact + pick(55, 75);
    for (const section of members) exits.set(section, { start, impact, end });
  }

  // [LAW:single-enforcer] Only the exits under this group can hold it up.
  // Light and loose debris are never blockers.
  for (const { members, delay } of wave(incoming, origin, 800, pick)) {
    let clear = 0;
    for (const section of members)
      for (const old of blockers.get(section)!)
        clear = Math.max(clear, exits.get(old)!.end);
    // A switch opens on the accepted picture, even beside a vacant slot.
    const start = Math.max(delay, outgoing.length ? clear + pick(40, 120) : 0);
    const end = start + pick(510, 610);
    const impact = end - pick(50, 85);
    for (const section of members)
      entrances.set(section, { start, impact, end });
  }
  return {
    duration,
    held,
    exits: cues("exit", exits, seed),
    entrances: cues("enter", entrances, ~seed),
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
  for (const cue of [...plan.exits, ...plan.entrances]) {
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
