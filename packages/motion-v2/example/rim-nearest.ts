import {
  createWorld,
  nearest,
  signedDistance,
  type Point,
  Region,
} from "@promptctl/candymotion";
import { pane, probes } from "./glasswing-pane.js";
import { result } from "./result.js";

const glass = Symbol("glass");
const actualMarks = [
  [[1, 2]],
  [[1, 2]],
  [[4, 2]],
  [[1, 2]],
  [
    [0, 2],
    [1, 2],
  ],
  [
    [2, 1],
    [1, 2],
    [3, 2],
    [2, 3],
  ],
  [[1, 1]],
];
function expect(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw Error(
      `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
}

for (const offset of [0, 2 ** 56]) {
  const first = pane(glass, false, offset);
  const order = (p: typeof first) =>
    probes.map(({ x, y }) => {
      const query = p.at(x, y);
      const hit = nearest(p.shape, query);
      expect(hit.signed, signedDistance(p.shape, query));
      return hit.points.map((mark) => ({
        at: p.local(mark),
        edges: mark.edges.map((e) => [p.local(e.start), p.local(e.end)]),
      }));
    });
  const hits = order(first);
  expect(
    hits.map((set) => set.map((mark) => mark.at)),
    actualMarks,
  );
  expect(hits[6]?.[0]?.edges, [
    [
      [3, 1],
      [1, 1],
    ],
    [
      [1, 1],
      [1, 3],
    ],
  ]);
  expect(order(pane(glass, true, offset)), hits);
  for (const [x, expected] of [
    [0.5 - 2 ** -54, 0],
    [0.5 + 2 ** -53, 1],
  ] as const)
    expect(nearest(first.shape, first.at(x, 2)).points.map(first.local), [
      [expected, 2],
    ]);

  const oblique = new Region(glass, [
    [first.at(0, 0), first.at(4, 0), first.at(0, 2)],
  ]);
  expect(nearest(oblique, first.at(3, 2)).points.map(first.local), [
    [12 / 5, 4 / 5],
  ]);
  const run = new Region(glass, [
    [
      first.at(0, 0),
      first.at(2, 0),
      first.at(4, 0),
      first.at(4, 4),
      first.at(0, 4),
    ],
  ]);
  const shared = nearest(run, first.at(2, -1)).points;
  expect(shared.map(first.local), [[2, 0]]);
  expect(shared[0].edges.length, 2);
}

const at = (x: number, y: number): Point<typeof glass> => ({
  frame: glass,
  x,
  y,
});
function rectangle(x: number, y: number, u: number, v: number) {
  return [at(x, y), at(u, y), at(u, v), at(x, v)];
}
const tiny = 2 ** -30;
const islands = new Region(glass, [
  rectangle(-2, -0.5, -1, 0.5),
  rectangle(1, tiny, 2, 1 + tiny),
]);
const separated = nearest(islands, at(0, 0));
expect(separated.signed, 1);
expect(
  separated.points.map(({ x, y }) => [x, y]),
  [[-1, 0]],
);

const stock = pane(glass);
const world = createWorld(Symbol("rivet guide"));
const live = result(
  world.install({ id: Symbol(), initial: stock.shape }, (v) => v),
);
const retained = nearest(result(world.read(live)), stock.at(0.5, 2));
const keepOpening = result(
  world.connect(
    [
      {
        role: "glass",
        accepts: (shape: Region<typeof glass>) => shape.contours.length === 2,
      },
    ],
    { glass: live },
  ),
);
const solid = new Region(glass, [rectangle(0, 0, 4, 4)]);
const stamp = world.revision;
const trySolid = world.set(live, solid);
if (
  trySolid.accepted ||
  world.revision !== stamp ||
  result(world.read(live)) !== stock.shape
)
  throw Error("refused shape published new rim authority");
result(world.withdraw(keepOpening));
result(world.set(live, solid));
const changed = nearest(result(world.read(live)), stock.at(0.5, 2));
expect([retained.signed, changed.signed], [-0.5, -0.5]);
expect(retained.points.map(stock.local), [
  [0, 2],
  [1, 2],
]);
expect(changed.points.map(stock.local), [[0, 2]]);
result(world.dispose());
expect(retained.points.map(stock.local), [
  [0, 2],
  [1, 2],
]);

// The rivet author can choose the left or right position explicitly.
const selected = (choose: "outer" | "opening") =>
  retained.points.find((point) => point.x === (choose === "outer" ? 0 : 1));
expect([selected("outer")?.x, selected("opening")?.x], [0, 1]);
