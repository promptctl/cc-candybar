import {
  type Face,
  responseOnly,
  impact,
  landing,
  lettering,
  shatter,
  fracture,
} from "../../src/render/impact";
import {
  crossing,
  crosswind,
  gather,
  orbit,
  rain,
  varied,
} from "../../src/render/approach";
import { glyphPaints } from "../../src/render/glyph-motion";
import { transitions } from "../../src/render/animations";
import { light, recoil } from "../../src/render/response";
import { movingFront, pointBurst, swarmOf } from "../../src/render/launch";
import { partKey } from "../../src/render/part";
import { inPixels, pictureOf } from "../../src/render/picture";

function tiles({ paint }: Face) {
  if (paint.kind !== "transfer")
    throw Error("Expected a face transferring material");
  return paint.tiles;
}

function bar() {
  const run = (key: string, text: string) => ({
    text,
    fg: "#61d6ab",
    [partKey]: { kind: "body" as const, key },
  });
  return inPixels(
    pictureOf([
      { runs: [run("left", "AFTERGLOW"), run("right", "DELIVERED")] },
    ]),
    ({ box }) => ({ x: box.x * 9.75, y: 0, w: box.w * 9.75, h: 22.5 }),
  );
}

const scrambleIn = transitions.scrambleIn.motion;
const backspaceOut = transitions.backspaceOut.motion;
const start = bar(),
  end = bar();
const options = { seed: 5, floor: 54, replace: new Set(["left"]) };

test("a landing's light can play without its recoil", () => {
  expect(recoil(0, 0, true)).toEqual({ shift: 0, light: 1 });
  expect(recoil(50, 0, true).shift).toBeCloseTo(1.7);
  expect(recoil(100, 0, true).shift).toBe(0);
  for (const direct of [true, false]) {
    const glow = light(50, 1, direct);
    expect(glow.light).toBeGreaterThan(0);
    expect(glow.light).toBe(recoil(50, 1, direct).light);
    expect(glow.shift).toBe(0);
    expect(recoil(860, 1, direct)).toEqual({ shift: 0, light: 0 });
  }
  expect(light(50, 1, false).light).toBeLessThan(light(50, 1, true).light);
});

test.each([
  shatter,
  scrambleIn,
  { ...scrambleIn, enter: lettering(glyphPaints.typeIn) },
])(
  "live readings keep their beat and released particles through a refit %#",
  (motion) => {
    const draw = (values: string[], y: number) =>
      inPixels(
        pictureOf([
          {
            runs: values.map((text, i) => ({
              text,
              fg: "#59acaa",
              [partKey]: { kind: "body" as const, key: String(i) },
            })),
          },
        ]),
        ({ box }) => ({ x: box.x * 8, y, w: box.w * 8, h: 18 }),
      );
    const initial = draw(["12 tokens", "Stop", "503", "503"], 50);
    const current = draw(["148 tokens", "Undo", "200", "503", "Details"], 25);
    const change = impact(initial, initial, { seed: 5, floor: 78, motion });
    const enters = change.plan.cues.filter((c) => c.kind === "enter");
    const first = Math.min(...enters.map((c) => c.impact));
    const ms = first - 49;
    const airborne = change.at(ms).particles;
    expect(airborne.length).toBeGreaterThan(0);
    change.refit(ms, current);
    const arrived = change.plan.cues.filter((c) => c.kind === "enter");
    expect(arrived).toHaveLength(5);
    for (const old of enters) {
      const next = arrived.find((c) => c.section.key === old.section.key)!;
      expect([next.seed, next.impact, next.end]).toEqual([
        old.seed,
        old.impact,
        old.end,
      ]);
    }
    const now = change.at(ms);
    expect(now.particles).toEqual(airborne);
    const arriving = now.faces.filter((f) => f.source === "after");
    expect(arriving.length).toBeGreaterThan(0);
    for (const face of arriving)
      for (const glyph of face.solid.section.glyphs) {
        expect(current.lines[0]).toContain(glyph);
        if (face.paint.kind === "letters")
          expect(face.paint.text.has(glyph.id)).toBe(true);
      }
    const hit = change.at(first);
    const cue = arrived.find((c) => c.impact === first)!;
    expect(
      hit.particles
        .filter((p) => p.launch.swarm === swarmOf(cue))
        .map((p) => p.launch),
    ).toEqual(pointBurst(cue));
    const settled = Math.max(...arrived.map((c) => c.end)) + 140;
    const flight = change.at(settled).particles;
    change.refit(settled, draw(["200 tokens", "Undo", "200", "503"], 50));
    const live = change.at(settled);
    expect(live.particles).toEqual(flight);
    expect(live.whole).toBe("after");
    expect(
      live.faces
        .flatMap((f) => f.solid.section.glyphs.map((g) => g.text))
        .join(""),
    ).toBe("200 tokensUndo200503");
    expect(change.at(change.plan.duration).done).toBe(true);
  },
);

test("each approach can arrive with either wind", () => {
  const enter = impact(start, end, options).plan.cues.find(
    (c) => c.kind === "enter",
  )!;
  const winds = new Map(
    [rain, crossing, crosswind, orbit].map((p) => [p, new Set<number>()]),
  );
  for (let seed = 0; seed < 32; seed++) {
    const cue = { ...enter, seed };
    const approach = varied(cue);
    gather(cue, (path, t) => {
      winds.get(approach)!.add(path.wind);
      return approach(path, t);
    })((cue.start + cue.impact) / 2);
  }
  for (const wind of winds.values()) expect(wind).toEqual(new Set([-1, 1]));
});

test("a fracture gives up exactly the tile that flies away, wherever the hit lands", () => {
  for (const x of [0, 90]) {
    const motion = {
      ...shatter,
      exit: fracture((cue) => movingFront({ ...cue, origin: { x, y: 0 } })),
    };
    const { plan, at } = impact(start, end, { ...options, motion });
    const cue = plan.cues.find((c) => c.kind === "exit")!;
    const face = (ms: number) =>
      at(ms).faces.find((f) => f.solid.section === cue.section)!;
    const before = face(cue.impact - 0.1);
    expect(before.paint.kind).toBe("whole");
    expect(before.strain).toBeGreaterThan(0.9);
    const first = at(cue.impact).particles;
    expect(first).toHaveLength(1);
    const hit = first[0]!;
    expect(Math.abs(hit.x - x)).toBeLessThan(5);
    const covered = (b: { x: number; y: number; w: number; h: number }) =>
      b.x <= hit.x && hit.x < b.x + b.w && b.y <= hit.y && hit.y < b.y + b.h;
    expect(before.edge.some((e) => covered(e.tile))).toBe(true);
    expect(tiles(face(cue.impact)).some(covered)).toBe(false);
    const middle = (cue.end + cue.impact) / 2;
    expect(tiles(face(middle)).length + at(middle).particles.length).toBe(
      movingFront(cue).length,
    );
    expect(face(cue.end)).toBeUndefined();
    expect(at(cue.end).particles.length).toBeGreaterThan(0);
  }
});

test("four paths converge on the same face, neighbors and metal", () => {
  const variants = [rain, crossing, crosswind, orbit].map((path) =>
    impact(start, end, {
      ...options,
      motion: { ...shatter, enter: landing(() => path) },
    }),
  );
  const [first] = variants;
  const { start: begin, impact: hit } = first!.plan.cues.find(
    (c) => c.kind === "enter",
  )!;
  const midway = variants.map(
    (v) => v.at((begin + hit) / 2).faces.flatMap((f) => f.air)[0]!,
  );
  expect(new Set(midway.map((p) => p.x + "," + p.y)).size).toBe(4);
  const locked = first!.at(hit);
  const label = (ms: number, key = "left") =>
    first!.at(ms).faces.find((f) => f.solid.section.key === key)!;
  expect(label(hit - 18).air.length).toBeGreaterThan(0);
  expect(tiles(label(hit - 18)).length).toBeGreaterThan(0);
  expect(label(hit).paint.kind).toBe("whole");
  expect(label(hit).light).toBe(1);
  expect(label(hit + 50).shift).toBeGreaterThan(1);
  expect(label(hit + 50).shift).toBeLessThanOrEqual(2);
  expect(label(hit + 50, "right").shift).toBeGreaterThan(0);
  expect(label(hit + 50, "right").light).toBeGreaterThan(0);
  expect(label(hit + 100).shift).toBe(0);
  expect(label(hit + 200).shift).toBe(0);
  for (const v of variants) {
    expect(v.at(hit)).toEqual(locked);
    expect(v.at(hit + 900).done).toBe(false);
    const final = v.at(v.plan.duration);
    expect(final.done).toBe(true);
    expect(final.particles).toEqual([]);
    expect(
      final.faces.every(
        (f) => !f.light && !f.shift && f.solid.phase === "settled",
      ),
    ).toBe(true);
  }
});

test("the same fitted cells can scramble, type or backspace under the sparks", () => {
  const change = impact(start, end, { ...options, motion: scrambleIn });
  const other = impact(start, end, {
    ...options,
    motion: { ...scrambleIn, enter: lettering(glyphPaints.typeIn) },
  });
  const enter = change.plan.cues.find((c) => c.kind === "enter")!;
  const ms = (enter.start + enter.impact) / 2;
  const a = change.at(ms),
    b = other.at(ms);
  expect(a.particles.length).toBeGreaterThan(0);
  expect(a.particles).toEqual(b.particles);
  expect(change.plan).toEqual(other.plan);
  const read = (frame: typeof a) =>
    end.lines[0]!.slice(0, 9)
      .map((g) =>
        frame.faces
          .flatMap((f) =>
            f.paint.kind === "letters" ? (f.paint.text.get(g.id) ?? []) : [],
          )
          .join(""),
      )
      .join("");
  expect(read(a)).not.toBe(read(b));
  expect(read(b)).toContain("█");
  const rest = Math.max(...change.plan.cues.map((c) => c.end)) + 100;
  expect(change.at(rest).whole).toBe("after");
  expect(change.at(rest).done).toBe(false);
  expect(change.at(rest)).toEqual(other.at(rest));
  const reverse = impact(end, start, { ...options, motion: backspaceOut });
  const exit = reverse.plan.cues.find((c) => c.kind === "exit")!;
  const during = reverse.at(exit.impact + 10);
  expect(read(during)).toContain("█");
  expect(during.particles.length).toBeGreaterThan(0);
});

test("a change to the reflected light leaves the incoming path and collision alone", () => {
  const fit = { seed: 5, floor: 54 };
  const bright = impact(start, end, fit);
  const dark = impact(start, end, {
    ...fit,
    motion: { ...shatter, response: () => ({ shift: 0, light: 0 }) },
  });
  const ms = bright.plan.cues.find((c) => c.kind === "enter")!.impact + 36;
  const a = bright.at(ms),
    b = dark.at(ms);
  expect(a.faces.some((f) => f.light > 0 && f.shift > 0)).toBe(true);
  expect(b.faces.every((f) => f.light === 0 && f.shift === 0)).toBe(true);
  expect(a.faces.map((f) => f.air)).toEqual(b.faces.map((f) => f.air));
  expect(a.particles).toEqual(b.particles);
  expect(bright.at(0).whole).toBe("before");
  expect(bright.at(bright.plan.duration - 50).whole).toBe("after");
});

test("recoil and flash can each play on their own with no replaced labels or debris", () => {
  const play = (part: "light" | "shift") => impact(start, start, {
    seed: 12, floor: 48, motion: responseOnly(part),
  });
  const bounce = play("shift");
  const flash = play("light");
  // The host releases its inert drawing as soon as it sees 'after'.
  expect(bounce.at(0).whole).not.toBe("after");
  const raised = bounce.at(50).faces;
  expect(raised.some(face => face.shift > 1)).toBe(true);
  expect(raised.every(face => face.light === 0)).toBe(true);
  const lit = flash.at(50).faces;
  expect(lit.some(face => face.light > 0)).toBe(true);
  expect(lit.every(face => face.shift === 0)).toBe(true);
  for (const effect of [flash, bounce]) {
    const sample = effect.at(50);
    expect(sample.faces).toHaveLength(2);
    expect(sample.particles).toHaveLength(0);
    expect(sample.faces.every(face => face.paint.kind === "whole")).toBe(true);
    expect(effect.at(effect.plan.duration)).toMatchObject({whole: "after", done: true});
  }
});

test("seeking back across a timed kick replays the same letters, contacts and cooling", () => {
  const settings = { ...options, motion: scrambleIn };
  const original = impact(start, end, settings);
  const entry = original.plan.cues.find((cue) => cue.kind === "enter")!;
  const hit = (entry.start + entry.impact) / 2 + 0.375;
  const target = original.at(hit).particles.find((p) => !p.contact)!;
  const impulses = [{ at: hit, swarm: target.launch.swarm, vx: 420, vy: -180 }];
  const replay = () => impact(start, end, { ...settings, impulses });
  const change = replay();
  const before = change.at(hit - 1);
  expect(before).toEqual(original.at(hit - 1));
  const time = entry.impact + 140;
  const through = change.at(time);
  expect(through.particles.some((p) => p.contact && p.heat > 0)).toBe(true);
  expect(through.particles).not.toEqual(original.at(time).particles);
  expect(change.at(change.duration - 1).done).toBe(false);
  expect(change.at(change.duration)).toMatchObject({ done: true, particles: [] });
  expect(change.at(time)).toEqual(through);
  expect(change.at(hit - 1)).toEqual(before);
  expect(replay().at(time)).toEqual(through);
});
