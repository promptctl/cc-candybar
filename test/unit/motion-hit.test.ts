import type { Camera, Scene, WebGLRenderer } from "three";
import { Drawing } from "../../packages/motion/src/drawing";
import { Dynamics } from "../../packages/motion/src/dynamics";
import { rectangle, type MaterialFit } from "../../packages/motion/src/geometry";
import type { Sheet } from "../../packages/motion/src/layout";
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

// [LAW:effects-at-boundaries] Picking reads the scene the drawing built. A
// renderer places it in the world before rasterizing, which this one skips.
// An ink stub only sizes a texture.
const renderer = {
  render(scene: Scene, camera: Camera) {
    scene.updateMatrixWorld();
    camera.updateMatrixWorld();
  },
} as unknown as WebGLRenderer;
const ink = { width: 200, height: 48 } as HTMLCanvasElement;
const cellPx = 10;

function control() {
  const sheet: Sheet = { originPx: [0, 0], sizePx: [100, 24], triangles: rectangle(0, 0, 100, 24), ink };
  const world = new Dynamics<string, Sheet>();
  atTestEnd("the motion solver", () => world.dispose());
  world.configure(0, resolve([[follow("job"), grab("job"), material("job", { density: 1, cuts: [0.7] })]]));
  const fit: MaterialFit<string, Sheet> = { kind: "refit", members: new Map([["job", { status: "fitted", sheet }]]) };
  world.fit(0, fit);
  const drawing = new Drawing<string>();
  atTestEnd("the drawing", () => drawing.dispose());
  drawing.render(renderer, world.sample(0).materials, 100, 24);
  return { world, drawing };
}

// [LAW:behavior-not-structure] The piece the pointer lands on, the cell it
// activates and the material a grip holds are one answer about one point.
test.each([
  [69.99999, 0, 6],
  [70, 0.7, 7],
  [70.00001, 0.7, 7],
  [71, 0.7, 7],
])("a press at %d px of a control cut at 70%% names one piece and one cell", (x, portion, cell) => {
  const { world, drawing } = control();
  const hit = drawing.hit(x / 100, 0.5)!;
  expect(hit.portion).toBe(portion);
  expect(Math.floor(hit.at[0] / cellPx)).toBe(cell);
  const grip = world.pick(hit)!;
  expect(grip.valid).toBe(true);
  grip.move(0, [x / 1000, 0.05]);
  const pulled = world.sample(25, "explicit").observation.pieces;
  expect(pulled.find(p => p.interval[0] === portion)!.velocity[1]).toBeGreaterThan(0);
  expect(pulled.find(p => p.interval[0] !== portion)!.velocity[1]).toBe(0);
});
