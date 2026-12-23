import type { Vec } from "../../packages/motion/src/contract";
import { Dynamics } from "../../packages/motion/src/dynamics";
import { contains, cut, onFace, rectangle, type Bounds, type Triangle } from "../../packages/motion/src/geometry";
import { ready } from "../../packages/motion/src/ready";
import { follow, grab, material } from "../../packages/motion/src/rules";
import { fixedSettings as resolve } from "../helpers/motion";
import { atTestEnd } from "../helpers/test-end";

beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => {
  jest.useRealTimers();
});

// A 100 px control of ten 10 px cells with a physical cut at 70%.
const sheet: Bounds = { originPx: [0, 0], sizePx: [100, 24], triangles: rectangle(0, 0, 100, 24) };
const cuts = [0.7];
const cellPx = 10;

// The weights along a→b and a→c at which a ray crosses a face's plane.
function weights([a, b, c]: Triangle, [x, y]: Vec): Vec {
  const [bx, by] = [b[0] - a[0], b[1] - a[1]],
    [cx, cy] = [c[0] - a[0], c[1] - a[1]];
  const [px, py] = [x - a[0], y - a[1]];
  const det = bx * cy - by * cx;
  return [(px * cy - py * cx) / det, (bx * py - by * px) / det];
}

// [LAW:behavior-not-structure] The piece a press lands on, the cell it
// activates and the material a grip holds are one answer about one point.
// The raycast names the face; its float32 crossing can stray past an edge.
// The left piece's own cut edge is exposed once the right piece moves away.
test.each([
  [69.99999, 69.99999, 0, 6],
  [70, 70, 0, 6],
  [70, 70 - 1e-6, 1, 7],
  [70.00001, 70.00001, 1, 7],
  [71, 71, 1, 7],
])("a press at %d px of a control cut at 70%% names one piece and one cell", (pointer, crossing, piece, cell) => {
  const portion = cut(sheet, cuts)[piece]!;
  const face = portion.triangles.find(t => contains([t], [pointer, 12]))!;
  const at = onFace(face, weights(face, [crossing, 12]));
  expect(Math.floor(at[0] / cellPx)).toBe(cell);

  const world = new Dynamics<string>();
  atTestEnd("the motion solver", () => world.dispose());
  world.configure(0, resolve([[follow("job"), grab("job"), material("job", { density: 1, cuts })]]));
  world.fit(0, { kind: "refit", members: new Map([["job", { status: "fitted", sheet }]]) });
  const grip = world.pick({ key: "job", portion: portion.interval[0], at })!;
  expect(grip.valid).toBe(true);
  grip.move(0, [at[0] / 1000, 0.05]);
  const pulled = world.sample(25, "explicit").observation.pieces;
  expect(pulled[piece]!.velocity[1]).toBeGreaterThan(0);
  expect(pulled[1 - piece]!.velocity[1]).toBe(0);
});

test("a crossing past any corner of any face stays on that face's own piece", () => {
  for (const { interval, triangles } of cut(sheet, cuts)) {
    const [left, right] = interval.map(f => f * sheet.sizePx[0]);
    for (const face of triangles)
      for (const stray of [[-1e-7, -1e-7], [1 + 1e-7, -1e-7], [-1e-7, 1 + 1e-7], [0.5 + 1e-7, 0.5 + 1e-7]] as Vec[]) {
        const [x, y] = onFace(face, stray);
        expect(x).toBeGreaterThanOrEqual(left!);
        expect(x).toBeLessThan(right!);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThan(sheet.sizePx[1]);
      }
  }
});
