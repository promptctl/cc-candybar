import {
  area,
  dividePlate,
  fracturePlate,
  locate,
  mapCut,
  Region,
  sameSurfacePoint,
  type Division,
  type Point,
} from "@promptctl/candymotion";

const stock = Symbol("impact stock");
const at = (x: number, y: number): Point<typeof stock> => ({
  frame: stock,
  x,
  y,
});
const rectangle = (x: number, y: number, w: number, h: number) => [
  at(x, y),
  at(x + w, y),
  at(x + w, y + h),
  at(x, y + h),
];
function requireValue<T>(value: T | undefined): T {
  if (value === undefined) throw Error("expected a division");
  return value;
}
function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw Error(message);
}
function areas(division: Division<typeof stock>) {
  return division.parts
    .map(({ region }) => area(region))
    .sort((a, b) => a - b)
    .join(",");
}
function owner(division: Division<typeof stock>, point: Point<typeof stock>) {
  const found = division.parts.filter(
    ({ region }) => locate(region, point) === "material",
  );
  check(found.length === 1, "a material mark must have exactly one owner");
  return found[0]!.id;
}

const pane = new Region(stock, [rectangle(0, 0, 4, 2)]);
const vertical = requireValue(fracturePlate(pane, at(1, 1)));
const moved = requireValue(fracturePlate(pane, at(1.5, 1)));
const through = (x: number, y: number) =>
  ({ kind: "through", direction: [x, y] }) as const;
const cross = (x: number, y: number) =>
  ({ kind: "cross", direction: [x, y] }) as const;
const horizontal = requireValue(fracturePlate(pane, at(1, 0.5), through(1, 0)));
const engraved = dividePlate(pane, at(0, 0.5), at(4, 0.5));
check(areas(vertical) === "2,6" && areas(moved) === "3,5", "strike position");
check(
  areas(horizontal) === "2,6" && areas(engraved) === "2,6",
  "authored direction",
);
check(
  owner(vertical, at(0.25, 1.5)) ===
    vertical.parts.find((p) => area(p.region) === 2)!.id,
  "vertical ownership",
);
check(
  owner(horizontal, at(3, 0.25)) ===
    horizontal.parts.find((p) => area(p.region) === 2)!.id,
  "horizontal ownership",
);
check(fracturePlate(pane, at(1, 3)) === undefined, "outside strike");
check(
  areas(requireValue(fracturePlate(pane, at(1, 0)))) === "2,6",
  "inward rim strike",
);
check(
  areas(requireValue(fracturePlate(pane, at(2, 1), through(1, 1)))) === "4,4",
  "rotated strike",
);
const punched = new Region(stock, [
  rectangle(0, 0, 4, 2).reverse(),
  rectangle(2, 0.75, 1, 0.5),
]);
const pierced = requireValue(fracturePlate(punched, at(1, 1)));
check(areas(pierced) === "2,5.5", "preserve a hole in the surviving piece");
check(
  fracturePlate(punched, at(2.5, 1)) === undefined,
  "a strike in a hole misses",
);
const fullLine = dividePlate(punched, at(0, 1), at(4, 1));
check(fullLine.seams.length === 2, "a full line skips the hole");
check(
  fullLine.seams.every((seam) => seam.start.x < seam.end.x),
  "full-line seams follow the authored direction",
);
const reversedLine = dividePlate(punched, at(4, 1), at(0, 1));
check(
  reversedLine.seams.every((seam) => seam.start.x > seam.end.x),
  "reversed seams retain the authored direction",
);

// A tangent on the ledge must not cut the distant arm on the same line.
const ledge = new Region(stock, [
  [at(0, 0), at(4, 0), at(4, 1), at(2, 1), at(2, 2), at(0, 2)],
]);
check(
  fracturePlate(ledge, at(3, 1), through(1, 0)) === undefined,
  "tangent ledge",
);
const fork = new Region(stock, [
  [
    at(0, 0),
    at(4, 0),
    at(4, 3),
    at(3, 3),
    at(3, 1),
    at(2, 1),
    at(2, 3),
    at(0, 3),
  ],
]);
const local = requireValue(fracturePlate(fork, at(1, 2), through(1, 0)));
check(areas(local) === "2,8", "a strike stops at the first exit");
check(
  owner(local, at(3.5, 2)) === owner(local, at(3.5, 2.5)),
  "distant arm stays intact",
);

// Each ray ends at its own first exit. The other arm is never crossed.
const forkCross = requireValue(fracturePlate(fork, at(1, 2), cross(1, 0)));
check(areas(forkCross) === "1,1,2,6", "local four-ray partition");
check(
  owner(forkCross, at(3.5, 1.5)) === owner(forkCross, at(3.5, 2.5)),
  "radial rays leave the distant arm intact",
);
const star = requireValue(fracturePlate(pane, at(1, 1), cross(1, 0)));
check(areas(star) === "1,1,3,3", "four-ray areas");
check(star.seams.length === 4, "one identity per unique ray");
const length = (edge: {
  start: Point<typeof stock>;
  end: Point<typeof stock>;
}) => Math.hypot(edge.end.x - edge.start.x, edge.end.y - edge.start.y);
check(
  star.seams.reduce((sum, edge) => sum + length(edge), 0) === 6,
  "unique seam length",
);
check(
  star.parts
    .flatMap((part) => part.newEdges)
    .reduce((sum, edge) => sum + length(edge), 0) === 12,
  "directed wall length",
);
check(
  new Set(star.seams.map((seam) => seam.key)).size === 4,
  "distinct seam identities",
);
for (const seam of star.seams) {
  check(seam.a !== seam.b, "distinct material owners");
  const left = star.parts.find((part) => part.id === seam.a)!;
  const right = star.parts.find((part) => part.id === seam.b)!;
  check(
    left.newEdges.some(
      (edge) =>
        edge.start.x === seam.start.x &&
        edge.start.y === seam.start.y &&
        edge.end.x === seam.end.x &&
        edge.end.y === seam.end.y,
    ),
    "left owner follows the seam",
  );
  check(
    right.newEdges.some(
      (edge) =>
        edge.start.x === seam.end.x &&
        edge.start.y === seam.end.y &&
        edge.end.x === seam.start.x &&
        edge.end.y === seam.start.y,
    ),
    "right owner opposes the seam",
  );
}
const rotated = requireValue(fracturePlate(pane, at(1.5, 1), cross(2, 1)));
for (const point of [at(0.1, 0.1), at(1.25, 0.75), at(2, 0.5), at(3, 1.25)])
  owner(rotated, point);
const quadrantHole = new Region(stock, [
  rectangle(0, 0, 4, 2).reverse(),
  rectangle(2, 1.25, 0.5, 0.5),
]);
check(
  areas(requireValue(fracturePlate(quadrantHole, at(1, 1), cross(1, 0)))) ===
    "1,1,2.75,3",
  "a hole in a quadrant retains its area",
);

const front = { domain: "face" as const, representation: stock, id: Symbol() };
const print = Symbol("print");
const mapping = mapCut(front, print, vertical.parts, () => ({
  frame: print,
  x: 2 ** 54,
  y: 0,
}));
const source = { face: front, local: at(0.5, 1) };
const found = mapping.survivors(source);
check(found.kind === "unique", "one front survives");
const original = mapping.sourceAt(found.value);
check(
  !!original &&
    original !== "new surface" &&
    sameSurfacePoint(original, source),
  "exact correspondence",
);
for (const piece of mapping.pieces)
  for (const wall of piece.walls)
    check(
      mapping.sourceAt({ face: wall.face, local: wall.start }) ===
        "new surface",
      "new wall provenance",
    );
