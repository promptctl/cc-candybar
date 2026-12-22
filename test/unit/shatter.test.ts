import { artwork, letters, sample as frame } from "../../site/ui/shatter/fit";
import { cut, duration, floor, ignition, principalAngle, step, world } from "../../site/ui/shatter/matter";

function sample(tokens = 1317) {
  const art = artwork(tokens, 11);
  const pieces = cut(art.spans, 813, ({ w, h }) => w * h);
  return {
    art, pieces,
    label: letters(art.faces[1]![art.meter]!, 813),
    run: world(pieces, art.width, art.height, 813),
  };
}

test("a nearly complete revolution aligns over the short arc in both directions", () => {
  for (const full of [-4, -1, 0, 1, 3]) {
    for (const delta of [-.03, .04])
      expect(principalAngle(full * 2 * Math.PI + delta)).toBeCloseTo(delta, 10);
  }
});

test("the compact strip preserves its meter at both extremes and withdraws it until readable", () => {
  const art = artwork(1000, 11, true);
  expect(art.spans).toEqual(artwork(4096, 11, true).spans);
  expect(art.width).toBeLessThan(artwork(1000, 11).width);
  const pieces = cut(art.spans, 813, ({ w, h }) => w * h);
  const run = world(pieces, art.width, art.height, 813);
  const read = (seconds: number) => frame(run, seconds, true, art.meter).readable;
  expect(read(0)).toBe(true);
  run.strike(813);
  expect(read(.9)).toBe(false);
  expect(read(duration)).toBe(true);
  expect(run.seek(duration).every((p) => p.face === 1)).toBe(true);
});

test("the paper tiles both joined rows once, with a center strike and overlapping departure and return", () => {
  const { art, pieces, run } = sample();
  const area = pieces.reduce((sum, piece) => sum + piece.w * piece.h, 0);
  expect(area).toBe(art.width * art.height);
  expect(pieces.length).toBeGreaterThan(200);
  const first = run.seek(ignition + .03);
  const ruptured = pieces.filter((_, i) => first[i]!.state === "loose");
  expect(ruptured.length).toBeGreaterThan(0);
  expect(ruptured.every((p) => Math.abs(p.cx - art.width / 2) < 25)).toBe(true);
  const later = run.seek(.76);
  expect(later.some((p) => p.state === "loose")).toBe(true);
  expect(later.some((p) => p.state === "bonded" && p.face === 1)).toBe(true);
  expect(later.some((p) => p.state === "bonded" && p.face === 0)).toBe(true);
});

test("a released chip hits, loses energy and cools before capture", () => {
  const { run, pieces } = sample();
  let poses = run.seek(.36);
  for (let t = .36 + step; t < .75; t += step) {
    const before = poses.map((p) => ({ ...p }));
    poses = run.seek(t);
    const i = poses.findIndex((p, i) =>
      p.state === "loose" && before[i]!.vy > 50 && p.vy < 0 &&
      Math.abs(floor - p.y - Math.hypot(pieces[i]!.w, pieces[i]!.h) / 2) < 1e-5);
    if (i < 0) continue;
    expect(-poses[i]!.vy).toBeLessThan(before[i]!.vy);
    expect(poses[i]!.heat).toBeGreaterThan(0);
    expect(poses[i]!.heat).toBeLessThan(before[i]!.heat);
    return;
  }
  throw Error("No hot fragment rebounded");
});

test("the same partly seated word churns across multiple glyph ticks while an edit leaves the flight intact", () => {
  const a = sample(), b = sample(3982);
  expect(a.pieces).toEqual(b.pieces);
  const words = new Set<string>();
  for (const time of [.88, .98, 1.08]) {
    const poses = a.run.seek(time);
    const meter = poses.filter((_, i) => a.pieces[i]!.section === a.art.meter);
    expect(meter.some((p) => p.state === "bonded" && p.face === 1)).toBe(true);
    expect(meter.some((p) => p.state !== "bonded")).toBe(true);
    const read = (scene: typeof a) => scene.label.at(scene.run.time - scene.run.startOf(1, scene.art.meter)!).join("");
    expect(b.run.seek(time)).toEqual(poses);
    expect(read(a)).toContain("1,317");
    expect(read(b)).toBe(read(a).replace("1,317", "3,982"));
    words.add(read(a));
  }
  expect(words.size).toBe(3);
  expect(b.run.seek(duration)).toEqual(a.run.seek(duration));
  expect(b.label.at(duration).join("").trim()).toBe("3,982 tokens");
});

test("force changes affect the next step, replay survives a rewind, and re-strike keeps the moving state and ink", () => {
  const { run, pieces, art } = sample();
  const first = structuredClone(run.seek(.78));
  run.setGravity(3100);
  expect(run.seek(.78)).toEqual(first);
  const changed = structuredClone(run.seek(1.04));
  expect(sample().run.seek(1.04)).not.toEqual(changed);
  run.seek(.15);
  expect(run.gravity).toBe(1600);
  expect(run.seek(1.04)).toEqual(changed);
  const elapsed = run.time - run.startOf(1, art.meter)!;
  run.strike(497);
  expect(run.seek(0)).toEqual(changed);
  expect(run.time - run.startOf(1, art.meter)!).toBeCloseTo(elapsed);
  const end = run.seek(duration);
  expect(end.every((p, i) => p.face === 0 && p.state === "bonded" &&
    p.x === pieces[i]!.cx && p.y === pieces[i]!.cy && !p.vx && !p.vy)).toBe(true);
});
