import { inscription, shatterMotion, type Strip } from "../../src/window-app/shatter-motion";
import { holds, seated, step } from "../../src/render/shatter/matter";

function strip(segment: number, x = 0, y = -20): Strip {
  return { segment, box: { x, y, w: 90, h: 20 } };
}

test("a wrapped label breaks together and only overlapping material holds back assembly", () => {
  const spanning = [strip(0, 0, -40), strip(0), strip(1, 90), strip(2, 180)];
  const playback = shatterMotion(spanning, [strip(0, 180), strip(1, 300)], 813);
  const breaking = playback.sample(0.15);
  expect(breaking.outgoing.map(holds)).toEqual([false, false, true, true]);
  const during = playback.sample(0.26);
  expect(holds(during.outgoing[3]!)).toBe(true);
  expect(inscription(during.incoming[0]!, during.time)).toBeUndefined();
  expect(inscription(during.incoming[1]!, during.time)?.resolved).toBe(0);
  const settled = playback.sample(3);
  expect(settled.done).toBe(true);
  expect(settled.incoming.every(seated)).toBe(true);
  playback.dispose();
});

test("scrambling runs through flight and only resolves after landing", () => {
  const motion = shatterMotion([strip(0)], [strip(0)], 813);
  const early = motion.sample(0.25);
  const later = motion.sample(0.35);
  expect(seated(later.incoming[0]!)).toBe(false);
  const from = inscription(early.incoming[0]!, early.time)!;
  const to = inscription(later.incoming[0]!, later.time)!;
  expect(to.resolved).toBe(0);
  expect(to.draw).toBeGreaterThan(from.draw);
  const landing = motion.sample(0.8);
  const text = inscription(landing.incoming[0]!, landing.time)!;
  expect(seated(landing.incoming[0]!)).toBe(true);
  expect(landing.done).toBe(false);
  expect(text.resolved).toBeGreaterThan(0);
  expect(text.resolved).toBeLessThan(1);
  const end = motion.sample(2);
  expect(end.done).toBe(true);
  expect(inscription(end.incoming[0]!, end.time)).toBeUndefined();
  motion.dispose();
});

test("dense bar motion depends on simulation time and seed, independent of display frames", () => {
  const rows = Array.from({length: 24}, (_, i) =>
    strip(i, i % 6 * 90, (Math.floor(i / 6) - 4) * 20));
  function play(seed: number, times: number[]) {
    const motion = shatterMotion(rows, rows, seed);
    for (const seconds of times) motion.sample(seconds);
    const frame = motion.sample(75 * step);
    const positions = frame.outgoing.flatMap(s => s.chips.map(p => [p.x, p.y, p.angle]));
    expect(frame.outgoing.some(holds)).toBe(true);
    expect(frame.incoming.some(seated)).toBe(true);
    expect(motion.sample(3).done).toBe(true);
    motion.dispose();
    return positions;
  }
  const once = play(813, []);
  expect(play(813, [0.013, 0.21, 0.405, 0.55])).toEqual(once);
  expect(play(814, [])).not.toEqual(once);
});
