import { Timeline } from "@promptctl/rich-js";
import { settingReel, onSessionClock } from "../../src/render/setting-reel";
import { tickFromMilliseconds } from "../../src/utils/instant";

const track = {
  key: "shade",
  received: tickFromMilliseconds(9300),
  from: "middle",
  to: "custom",
  start: 1_800_000_000,
  minHold: 1 / 14,
};
const options = ["muted", "middle", "bright"];

// Follow the exact deadline the feed receives. This also checks rounding at a
// large epoch, where adding a relative step can round down to the old frame.
function samples(rate: number, minHold: number) {
  const relative = settingReel({ ...track, minHold }, options);
  const clock = Timeline.withRate(Timeline.play(0), track.start, rate);
  const reel = onSessionClock(clock, track.start, relative);
  const holds: number[] = [];
  const values: string[] = [];
  let at = track.start;
  for (;;) {
    values.push(reel.at(at));
    const next = reel.validUntil(at);
    if (next === Infinity) break;
    expect(next).toBeGreaterThan(at);
    expect(next).toBeLessThanOrEqual(track.start + 8 / rate + 0.000001);
    holds.push(next - at);
    expect(holds.length).toBeLessThan(120);
    at = next;
  }
  expect(reel.at(at + 100)).toBe(track.to);
  return { values, holds, seconds: at - track.start };
}

test("the ordered strip brakes geometrically and settles even on a custom landing", () => {
  const normal = samples(1, track.minHold);
  expect(normal.values[0]).toBe(track.from);
  expect(normal.values.at(-1)).toBe(track.to);
  expect(new Set(normal.values)).toEqual(new Set([...options, track.to]));
  expect(normal.seconds).toBeGreaterThanOrEqual(3);
  const tail = normal.holds.slice(-5);
  for (let i = 1; i < tail.length; i++)
    expect(tail[i]! / tail[i - 1]!).toBeCloseTo(1.3, 4);
  expect(samples(1, track.minHold)).toEqual(normal);
  const fast = samples(5, track.minHold);
  expect(fast.values).toEqual(normal.values);
  expect(fast.seconds * 5).toBeCloseTo(normal.seconds, 5);
});

test("a polled reel gives each intermediate option a whole second on screen", () => {
  const poll = samples(1, 1);
  expect(poll.values.length).toBeGreaterThan(2);
  expect(Math.min(...poll.holds)).toBeGreaterThanOrEqual(1 - 1e-6);
});
