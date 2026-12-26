import type { Vec } from "../../packages/motion/src/contract";
import { Dynamics } from "../../packages/motion/src/dynamics";
import {
  contains,
  cut,
  onFace,
  rectangle,
  type Bounds,
  type Triangle,
} from "../../packages/motion/src/geometry";
import { ready } from "../../packages/motion/src/ready";
import { follow, grab, material } from "../../packages/motion/src/rules";
import { fixedSettings as resolve, partIds } from "../helpers/motion";
import { atTestEnd } from "../helpers/test-end";

beforeAll(() => {
  jest.useFakeTimers();
  return ready();
});
afterAll(() => {
  jest.useRealTimers();
});

// A 100 px control with a physical cut at 70%.
const sheet: Bounds = {
  originPx: [0, 0],
  sizePx: [100, 24],
  triangles: rectangle(0, 0, 100, 24),
};
const cuts = [0.7];

// The weights along a→b and a→c at which a ray crosses a face's plane.
function weights([a, b, c]: Triangle, [x, y]: Vec): Vec {
  const [bx, by] = [b[0] - a[0], b[1] - a[1]],
    [cx, cy] = [c[0] - a[0], c[1] - a[1]];
  const [px, py] = [x - a[0], y - a[1]];
  const det = bx * cy - by * cx;
  return [(px * cy - py * cx) / det, (bx * py - by * px) / det];
}

// [LAW:behavior-not-structure] The piece a press lands on and the material
// a grip holds are one answer about one point. The raycast names the face;
// its float32 crossing can stray past an edge. The cell a press activates
// is the layout adapter's, proven through real picking in the Chrome tier.
test.each([
  [69.99999, 69.99999, 0],
  [70, 70, 0],
  [70, 70 - 1e-6, 1],
  [70.00001, 70.00001, 1],
  [71, 71, 1],
])(
  "a press at %d px of a control cut at 70%% holds the piece its face names",
  (pointer, crossing, piece) => {
    const portion = cut(sheet, cuts)[piece]!;
    const face = portion.triangles.find((t) => contains([t], [pointer, 12]))!;
    const uv = onFace(
      portion.uv[portion.triangles.indexOf(face)]!,
      weights(face, [crossing, 12]),
    );
    expect(uv[0]).toBeGreaterThanOrEqual(portion.interval[0]);
    expect(uv[0]).toBeLessThanOrEqual(portion.interval[1]);

    const world = new Dynamics<string>();
    atTestEnd("the motion solver", () => world.dispose());
    world.configure(
      0,
      resolve([
        [follow("job"), grab("job"), material("job", { density: 1, cuts })],
      ]),
    );
    world.fit(0, {
      kind: "refit",
      members: new Map([["job", { status: "fitted", sheet }]]),
    });
    const ids = partIds(world, "job");
    const grip = world.pick({ key: "job", partId: ids[piece]!, uv })!;
    expect(grip.valid).toBe(true);
    grip.move(0, [(uv[0] * sheet.sizePx[0]) / 1000, 0.05]);
    const pulled = world.sample(25, "explicit").observation.pieces;
    expect(pulled[piece]!.velocity[1]).toBeGreaterThan(0);
    expect(pulled[1 - piece]!.velocity[1]).toBe(0);
  },
);

test("a crossing past any corner of any face stays within that face", () => {
  for (const {
    interval: [left, right],
    uv,
  } of cut(sheet, cuts)) {
    for (const face of uv)
      for (const stray of [
        [-1e-7, -1e-7],
        [1 + 1e-7, -1e-7],
        [-1e-7, 1 + 1e-7],
        [0.5 + 1e-7, 0.5 + 1e-7],
      ] as Vec[]) {
        const [x, y] = onFace(face, stray);
        expect(x).toBeGreaterThanOrEqual(left);
        expect(x).toBeLessThanOrEqual(right);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(1);
      }
  }
});

// [LAW:behavior-not-structure] A solid rectangle is solid. Its two faces
// share a diagonal, and a point beside that diagonal is inside one of them
// at every width, as a point just past the outer edge is inside neither.
test.each([55, 56, 57])(
  "a point beside the shared diagonal of a %d px rectangle lies in its material",
  (width) => {
    const triangles = rectangle(0, 0, width, 22);
    expect(contains(triangles, [0.3 * width, 0.3 * 22])).toBe(true);
    expect(contains(triangles, [width + 1e-9, 11])).toBe(false);
  },
);

// A cut clips both faces across their shared diagonal. Each must cut it at
// the same point, or a sliver along the diagonal belongs to no piece.
test("every point on the diagonal of a cut sheet lies in one of its pieces", () => {
  const missed: string[] = [];
  for (let width = 20; width <= 120; width++)
    for (const height of [18, 20, 22])
      for (const cuts of [[0.5], [0.3, 0.7]]) {
        const pieces = cut(
          {
            originPx: [0, 0],
            sizePx: [width, height],
            triangles: rectangle(0, 0, width, height),
          },
          cuts,
        );
        for (let i = 1; i < 40; i++) {
          const x = (i / 40) * width;
          if (
            !pieces.some((p) =>
              contains(p.triangles, [x, (x * height) / width]),
            )
          )
            missed.push(`${width}x${height} cut at ${cuts} at x=${x}`);
        }
      }
  expect(missed).toEqual([]);
});

// A press exactly on the cut belongs to the piece that won it, and a resize
// keeps it there. Rediscovering the piece from the sheet fraction would
// round the press just outside it and drop the hand.
test("a press on a cut keeps pulling its own piece through a resize", () => {
  const sheetOf = (width: number): Bounds => ({
    originPx: [0, 0],
    sizePx: [width, 20],
    triangles: rectangle(0, 0, width, 20),
  });
  const before = sheetOf(101);
  const right = cut(before, cuts)[1]!;
  const crossing: Vec = [Math.fround(0.7 * 101), 15];
  const face = right.triangles.find((t) =>
    contains([t], [crossing[0] + 0.01, 15]),
  )!;
  const uv = onFace(
    right.uv[right.triangles.indexOf(face)]!,
    weights(face, crossing),
  );
  expect(uv[0]).toBe(right.interval[0]);

  const world = new Dynamics<string>();
  atTestEnd("the motion solver", () => world.dispose());
  world.configure(
    0,
    resolve([
      [follow("job"), grab("job"), material("job", { density: 1, cuts })],
    ]),
  );
  world.fit(0, {
    kind: "refit",
    members: new Map([["job", { status: "fitted", sheet: before }]]),
  });
  const [, rightPart] = partIds(world, "job");
  const grip = world.pick({ key: "job", partId: rightPart!, uv })!;
  grip.move(0, [(uv[0] * 101) / 1000, 0.025]);
  world.fit(1, {
    kind: "refit",
    members: new Map([["job", { status: "fitted", sheet: sheetOf(100) }]]),
  });
  expect(grip.valid).toBe(true);
  const pulled = world.sample(25, "explicit").observation.pieces;
  expect(pulled[1]!.velocity[1]).toBeGreaterThan(0.05);
  expect(pulled[0]!.velocity[1]).toBeCloseTo(0, 6);
});

// Two rows of one control, the upper one `width` px of the lower's 50, cut
// at 10%. A refit changes only their height, unless `upper` says otherwise.
function rows(width: number, height: number, upper = width): Bounds {
  return {
    originPx: [0, 0],
    sizePx: [50, 2 * height],
    triangles: [
      ...rectangle(0, 0, upper, height),
      ...rectangle(0, height, 50, height),
    ],
  };
}

// Press the right piece, pull it down, then refit a world and its reopened
// checkpoint alike.
function pulledThroughRefit(
  width: number,
  press: Vec,
  before: Bounds,
  after: Bounds,
  split = 0.1,
) {
  const world = new Dynamics<string>();
  atTestEnd("the motion solver", () => world.dispose());
  world.configure(
    0,
    resolve([
      [
        follow("job"),
        grab("job"),
        material("job", { density: 1, cuts: [split] }),
      ],
    ]),
  );
  world.fit(0, {
    kind: "refit",
    members: new Map([["job", { status: "fitted", sheet: before }]]),
  });
  const [, rightPart] = partIds(world, "job");
  const grip = world.pick({
    key: "job",
    partId: rightPart!,
    uv: [press[0] / before.sizePx[0], press[1] / before.sizePx[1]],
  })!;
  grip.move(0, [width / 1000, 0.03]);
  const reopened = world.capture().open();
  atTestEnd("the reopened solver", () => reopened.dispose());
  for (const w of [world, reopened])
    w.fit(1, {
      kind: "refit",
      members: new Map([["job", { status: "fitted", sheet: after }]]),
    });
  return {
    valid: grip.valid,
    reopened: reopened.heldGrips().size,
    pull: [world, reopened].map(
      (w) => w.sample(25, "explicit").observation.pieces[1]!.velocity[1],
    ),
  };
}

// [LAW:behavior-not-structure] A press on the end of a row is a point of its
// material, and a refit that leaves that end in place keeps the drag, live
// and reopened. At 40 px a fraction across the piece rebuilt the point just
// past the row; at 28 px a fraction of the sheet did. Taking the row's end
// away releases the press instead.
test.each([40, 28])(
  "a press on the end of a %d px row keeps its drag through a height-only refit",
  (width) => {
    const kept = pulledThroughRefit(
      width,
      [width, 10],
      rows(width, 20),
      rows(width, 21),
    );
    expect(kept.valid).toBe(true);
    expect(kept.reopened).toBe(1);
    for (const v of kept.pull) expect(v).toBeGreaterThan(0.05);

    const lost = pulledThroughRefit(
      width,
      [width, 10],
      rows(width, 20),
      rows(width, 21, width - 1),
    );
    expect(lost.valid).toBe(false);
    expect(lost.reopened).toBe(0);
    for (const v of lost.pull) expect(v).toBeLessThan(kept.pull[0]! / 2);
  },
);

// [LAW:behavior-not-structure] The shorter row's end survives a change in
// scale. Shrinking the row by one cell at the same scale takes it away.
test.each([
  [3, 4, 14, 9],
  [7, 12, 8, 9],
])(
  "a grip at column %d of %d follows a scale change from %d to %d px",
  (edge, columns, from, to) => {
    const layout = (cell: number, upper = edge): Bounds => ({
      originPx: [0, 0],
      sizePx: [columns * cell, 40],
      triangles: [
        ...rectangle(0, 0, upper * cell, 20),
        ...rectangle(0, 20, columns * cell, 20),
      ],
    });
    const press: Vec = [edge * from, 10];
    const pull = (after: Bounds) =>
      pulledThroughRefit(press[0], press, layout(from), after, 0.5);
    const kept = pull(layout(to)),
      lost = pull(layout(to, edge - 1));
    expect([kept.valid, kept.reopened]).toEqual([true, 1]);
    expect([lost.valid, lost.reopened]).toEqual([false, 0]);
    for (const v of kept.pull) expect(v).toBeGreaterThan(lost.pull[0]!);
  },
);

// The sheet's own edge moves with its size, as a cut does: a press on the
// bottom of a 29 px sheet stays on it at 30 px.
test("a press on the bottom edge stays on the material through a height change", () => {
  const sheetOf = (height: number): Bounds => ({
    originPx: [0, 0],
    sizePx: [50, height],
    triangles: rectangle(0, 0, 50, height),
  });
  const kept = pulledThroughRefit(25, [25, 29], sheetOf(29), sheetOf(30));
  expect(kept.valid).toBe(true);
  expect(kept.reopened).toBe(1);
});
