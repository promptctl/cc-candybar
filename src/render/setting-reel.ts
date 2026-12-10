import { Animation, Timeline } from "@promptctl/rich-js";
import type { SettingTrack } from "../renderer-interface/settings-transition.js";
import { settingSeed } from "../config/setting-seed.js";

// At a high session rate two screen refreshes can exceed the nominal stop.
// Reserve one readable intermediate hold even on the one-Hz statusline.
export function reelSeconds(track: SettingTrack): number {
  const nominal = 3 + (5 * settingSeed(track.received, track.key)) / 2 ** 32;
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
