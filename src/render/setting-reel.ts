import { Animation, Timeline } from "@promptctl/rich-js";
import type {
  DealTrack,
  SettingTrack,
} from "../renderer-interface/settings-transition.js";
import { settingSeed } from "../config/setting-seed.js";
import { seedFraction } from "../utils/seed.js";
import { ringAround } from "./option-ring.js";

// At a high session rate two screen refreshes can exceed the nominal stop.
// Reserve one readable intermediate hold even on the one-Hz statusline.
export function reelSeconds(track: SettingTrack): number {
  const nominal = 3 + 5 * seedFraction(settingSeed(track.received, track.key));
  return Math.max(nominal, 2 * track.minHold);
}
const BRAKE = 1.3;

// Work backwards from the landing. The cruise holds have equal duration and
// each braking hold lasts 1.3 times its predecessor. The terminal constant
// supplies both the written value and its infinite validity.
export function settingReel(
  track: SettingTrack,
  options: readonly string[],
): Animation<string> {
  const strip = options.includes(track.to) ? options : [track.to, ...options];
  const stop = reelSeconds(track);
  let after = Animation.constant(track.to);
  let remaining = stop;
  let index = strip.indexOf(track.to);
  const floor = Math.max(1 / 14, track.minHold);
  let gap = Math.max(floor, Math.min(1.4, stop * 0.8 * (1 - 1 / BRAKE)));
  while (remaining >= gap + floor) {
    index = (index + strip.length - 1) % strip.length;
    // With just one intermediate refresh, keep it distinct from both ends
    // whenever the domain contains a third choice.
    if (
      remaining === stop &&
      strip.length > 2 &&
      strip[index] === track.from &&
      remaining - gap < 2 * floor
    )
      index = (index + strip.length - 1) % strip.length;
    after = Animation.sequence(Animation.constant(strip[index]!), gap, after);
    remaining -= gap;
    gap = Math.max(floor, gap / BRAKE);
  }
  return Animation.sequence(Animation.constant(track.from), remaining, after);
}

// Sample a relative animation on the session timeline. rich-js maps its next
// transition back to the first representable wall instant that reaches it.
export function onSessionClock(
  clock: Timeline,
  start: number,
  animation: Animation<string>,
) {
  return Timeline.run(clock, Timeline.run(Timeline.play(start), animation));
}

// [LAW:effects-at-boundaries] The receipt and full setting key seed both draws.
// Separate draws keep a reel's starting position independent of its stop time.
type DealReceipt = Pick<DealTrack, "key" | "received">;

function dealFraction(track: DealReceipt, draw: "start" | "stop"): number {
  return seedFraction(settingSeed(track.received, `${track.key}:${draw}`));
}

export function dealReelSeconds(track: DealReceipt): number {
  return 3 + 5 * dealFraction(track, "stop");
}

const CRUISE_HZ = 14;

// A deal uses the editor's option order. A custom landing occupies one extra
// position on the strip. Every tick, including the landing, advances one place.
export function dealReel(
  track: Pick<DealTrack, "key" | "received" | "to">,
  options: readonly string[],
): Animation<string> {
  const strip = options.includes(track.to) ? options : [track.to, ...options];
  const start = Math.floor(dealFraction(track, "start") * strip.length);
  const stop = dealReelSeconds(track);
  // Round down to the spacing of representable times at the stop. Subtracting
  // the final hold from the stop can otherwise stretch its 1.4 s cap by an ulp.
  const resolution = 2 ** (Math.floor(Math.log2(stop)) - 52);
  const gapLimit = Math.min(1.4, 0.8 * stop * (1 - 1 / BRAKE));
  const finalGap = Math.floor(gapLimit / resolution) * resolution;
  const tailSpan = (count: number) =>
    (finalGap * (1 - BRAKE ** -count)) / (1 - 1 / BRAKE);

  // Fit the tail at the minimum cruise speed. Round the travel forward to the
  // landing position, then extend the tail while the handoff still slows down.
  let tail = Math.max(
    1,
    1 + Math.floor(Math.log(finalGap * CRUISE_HZ) / Math.log(BRAKE)),
  );
  const nominal = Math.ceil(CRUISE_HZ * (stop - tailSpan(tail))) + tail;
  const ticks = nominal + ringAround(strip, track.to)(-start - nominal);
  while (tail + 1 < ticks) {
    const candidate = tail + 1;
    const cruiseSpan = stop - tailSpan(candidate);
    if (
      cruiseSpan <= 0 ||
      finalGap / BRAKE ** tail < cruiseSpan / (ticks - candidate)
    )
      break;
    tail = candidate;
  }
  const cruiseTicks = ticks - tail;
  const cruiseGap = (stop - tailSpan(tail)) / cruiseTicks;

  // [LAW:one-source-of-truth] Index every boundary from its own endpoint.
  // In particular, the last tick lands at exactly stop without accumulating
  // rounded intervals. Tick zero holds the seeded position before the spin.
  function boundary(tick: number): number {
    if (tick === 0) return -Infinity;
    if (tick > ticks) return Infinity;
    return tick < cruiseTicks
      ? tick * cruiseGap
      : stop - tailSpan(ticks - tick);
  }

  // [LAW:no-ambient-temporal-coupling] Look up the last tick reached on the
  // elapsed real-seconds timeline. Seeking in either direction costs O(log ticks).
  function tickAt(elapsed: number): number {
    let low = 0;
    let high = ticks + 1;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (boundary(mid) <= elapsed) low = mid;
      else high = mid;
    }
    return low;
  }

  return Animation.of({
    at: (t: number) => strip[(start + tickAt(t)) % strip.length]!,
    validFrom: (t: number) => boundary(tickAt(t)),
    validUntil: (t: number) => boundary(tickAt(t) + 1),
    reduced: () => Animation.cut(strip[start]!, track.to),
  });
}
