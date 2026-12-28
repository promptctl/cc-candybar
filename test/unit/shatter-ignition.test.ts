import { artwork, rowHeight } from "../../site/ui/shatter/fit";
import { ignition } from "../../site/ui/shatter/ignition";
import { activeMotion, type Support } from "../../src/render/shatter/matter";
import { assemble, shatter, stage } from "../../site/ui/shatter/sequence";

const tip = Array.from({ length: rowHeight }, (_, i) => Math.round(11 * Math.min(i + 1, rowHeight - i) / 15));
const art = artwork(false, 1317, false, 11, tip, 813, 24);

function spark(supports: readonly Support[], index: number) {
  const s = supports[index]!, box = art.bounds[index]!;
  const point = ignition(s, supports, activeMotion(s)!, box.w);
  return { x: box.x + point.x * box.w, y: box.y + point.y * box.h, second: point.second };
}

function outgoing(index: number, earlier: number[], teleport?: number) {
  const scene = stage(art);
  scene.play(shatter({ wave: (i, base) => ({
    ...base, effect: i === teleport ? "teleport" : "burn",
    delay: earlier.includes(i) ? earlier.indexOf(i) : earlier.length,
  }) }));
  return spark(scene.layers[0]!.supports, index);
}

test("a fire follows the latest touching edge even when the previous flame is gone", () => {
  // The ninth segment is directly below the first. Its right neighbor
  // burns next, then an unrelated one at the far end of the bar.
  const box = art.bounds[8]!;
  const top = outgoing(8, [9, 0]);
  expect(top.y).toBeCloseTo(box.y + .5);
  const overlap = art.sites[0]!.rows.at(-1)!;
  expect(top.x).toBeGreaterThan(overlap.x);
  expect(top.x).toBeLessThan(overlap.x + overlap.w);
  const right = outgoing(8, [0, 9, 23]);
  const row = art.sites[8]!.rows[Math.floor(right.y - box.y)]!;
  expect(right.x).toBeCloseTo(row.x + row.w - .5);
  expect(right.second).toBe(-1);
});

test("isolated sparks ignore simultaneous fires, separated segments and teleporting neighbors", () => {
  const isolated = outgoing(1, []);
  expect(outgoing(1, [23, 0], 0)).toEqual(isolated);
  expect(outgoing(1, [0])).not.toEqual(isolated);
});

test("Burn in catches on the shared arrow after the previous entrance has settled", () => {
  const scene = stage<typeof art>(null);
  scene.play(assemble(art, { effect: "burn", oneAtATime: true, wave: (i, base) => ({ ...base, delay: i }) }));
  scene.advanceTo(.8);
  const supports = scene.current!.supports;
  expect(supports[0]!.arrival!.seatedAt).toBeDefined();
  const point = spark(supports, 1);
  const row = art.sites[1]!.rows[Math.floor(point.y - art.bounds[1]!.y)]!;
  expect(point.x).toBeCloseTo(row.x + .5);
  expect(point.second).toBe(-1);
});
