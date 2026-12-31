import {
  area,
  cut,
  dividePlate,
  firstExit,
  fracturePlate,
  locate,
  mapCut,
  Region,
  sameSurfacePoint,
  sameRegion,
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
// A provider can return fresh point objects for each traversal.
class CopiedRegion extends Region<typeof stock> {
  override get contours() {
    return Object.freeze(
      super.contours.map((loop) =>
        Object.freeze(loop.map((point) => Object.freeze({ ...point }))),
      ),
    );
  }
}
const copiedPane = new CopiedRegion(stock, [rectangle(0, 0, 4, 2)]);
check(sameRegion(pane, copiedPane), "copied storage describes the same stock");
check(
  cut(copiedPane, at(1, 0), at(1, 2))
    .map(({ region }) => area(region))
    .sort((a, b) => a - b)
    .join() === "2,6",
  "full cuts use exact incidence across provider reads",
);
check(
  areas(requireValue(fracturePlate(copiedPane, at(1, 1)))) === "2,6" &&
    areas(
      requireValue(
        fracturePlate(copiedPane, at(1, 1), {
          kind: "cross",
          direction: [1, 0],
        }),
      ),
    ) === "1,1,3,3",
  "local fractures use exact incidence across provider reads",
);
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
check(
  owner(engraved, at(3, 0.25)) ===
    engraved.parts.find((p) => area(p.region) === 2)!.id,
  "the engraved line owns the same material side",
);
check(
  vertical.seams.length === 1 &&
    vertical.parts.reduce((n, part) => n + part.newEdges.length, 0) === 2,
  "one seam has two directed walls",
);
const verticalWalls = vertical.parts.flatMap((part) => part.newEdges);
check(
  verticalWalls.some(
    ({ start, end }) =>
      start.x === 1 && start.y === 0 && end.x === 1 && end.y === 2,
  ) &&
    verticalWalls.some(
      ({ start, end }) =>
        start.x === 1 && start.y === 2 && end.x === 1 && end.y === 0,
    ),
  "the two walls oppose each other along the expected seam",
);
check(fracturePlate(pane, at(1, 3)) === undefined, "outside strike");
const foreign = Symbol("other stock");
let wrongFrame = false;
try {
  // @ts-expect-error A strike must use the stock's material frame.
  fracturePlate(pane, { frame: foreign, x: 1, y: 1 });
} catch (error) {
  wrongFrame = error instanceof RangeError;
}
check(wrongFrame, "foreign material frame is rejected");
for (const invalid of [
  null,
  {},
  { kind: "cross" },
  { kind: "through", direction: null },
  { kind: "through", direction: [0, 0] },
  { kind: "cross", direction: [1, NaN] },
  { kind: "through", direction: [1] },
  { kind: "unknown", direction: [1, 0] },
]) {
  let rejected = false;
  try {
    Reflect.apply(fracturePlate, undefined, [pane, at(2, 1), invalid]);
  } catch (error) {
    rejected = error instanceof RangeError;
  }
  check(rejected, "malformed explicit layouts are rejected");
}
for (const direction of [new Float64Array([1, 0]), { 0: 1, 1: 0 }])
  check(
    Reflect.apply(firstExit, undefined, [pane, at(1, 1), direction, 5])
      ?.distance === 3,
    "ray directions use their indexed components",
  );
let xReads = 0,
  yReads = 0;
const cursor = {
  get 0() {
    xReads++;
    return 1;
  },
  get 1() {
    yReads++;
    return 0;
  },
};
check(
  Reflect.apply(firstExit, undefined, [pane, at(1, 1), cursor, 5])?.distance ===
    3 &&
    xReads === 1 &&
    yReads === 1,
  "read each direction component once",
);
check(
  areas(requireValue(fracturePlate(pane, at(1, 0)))) === "2,6",
  "inward rim strike",
);
check(
  areas(requireValue(fracturePlate(pane, at(0, 0)))) === "2,6",
  "a corner strike follows the inward bisector",
);
const cornerRays = requireValue(fracturePlate(pane, at(2, 1), cross(2, 1)));
check(
  cornerRays.seams.length === 4 &&
    cornerRays.parts.reduce((sum, part) => sum + area(part.region), 0) === 8,
  "a ray reaching a vertex splits both incident walls",
);
check(
  areas(requireValue(fracturePlate(pane, at(2, 1), through(1, 1)))) === "4,4",
  "rotated strike",
);
class CrossLayout {
  static readonly kind = "cross";
  static readonly direction = [1, 0] as const;
}
check(
  areas(requireValue(fracturePlate(pane, at(1, 1), CrossLayout))) === "1,1,3,3",
  "layout fields can be supplied by a callable provider",
);
const punched = new Region(stock, [
  rectangle(0, 0, 4, 2).reverse(),
  rectangle(2, 0.75, 1, 0.5),
]);
const pierced = requireValue(fracturePlate(punched, at(1, 1)));
check(areas(pierced) === "2,5.5", "preserve a hole in the surviving piece");
const reversedPunched = new Region(stock, [
  rectangle(2, 0.75, 1, 0.5).reverse(),
  rectangle(0, 0, 4, 2),
]);
const reversedPierce = requireValue(fracturePlate(reversedPunched, at(1, 1)));
check(
  areas(reversedPierce) === "2,5.5" &&
    !reversedPierce.parts.some(
      ({ region }) => locate(region, at(2.5, 1)) === "material",
    ),
  "reversed contours preserve the hole",
);
check(
  fracturePlate(punched, at(2.5, 1)) === undefined,
  "a strike in a hole misses",
);
let slitRefused = false;
try {
  fracturePlate(punched, at(1, 1), through(1, 0));
} catch (error) {
  slitRefused = error instanceof RangeError;
}
check(
  slitRefused && area(punched) === 7.5,
  "a slit refuses without changing stock",
);
const distant = 2 ** 54;
const farPane = new Region(stock, [rectangle(distant, distant, 16, 8)]);
check(
  areas(requireValue(fracturePlate(farPane, at(distant + 4, distant + 4)))) ===
    "32,96",
  "exact local strike at a distant placement",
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
const notch = new Region(stock, [
  [at(0, 0), at(6, 0), at(6, 4), at(4, 4), at(3, 2), at(2, 4), at(0, 4)],
]);
function coversCount(
  division: Division<typeof stock>,
  point: Point<typeof stock>,
) {
  return division.parts.filter(({ region }) => {
    const where = locate(region, point);
    return where === "boundary" || where === "material";
  }).length;
}
for (const mark of [at(1, 2), at(3, 2)]) {
  const tangent = requireValue(fracturePlate(notch, mark, through(1, 0)));
  check(areas(tangent) === "5,5,12", "a tangent vertex separates three pieces");
  check(tangent.seams.length === 2, "a through seam splits at the rim contact");
  check(coversCount(tangent, at(3, 2)) === 3, "three pieces own the contact");
}
check(
  areas(requireValue(fracturePlate(notch, at(1, 2), cross(1, 0)))) ===
    "2,2,3,5,10",
  "cross rays retain intermediate rim contacts",
);
const angled = new Region(stock, [[at(0, 0), at(4, 3), at(-1, 5.5)]]);
const angledDefault = requireValue(fracturePlate(angled, at(2, 1.5)));
for (const p of [at(0.5, 3.5), at(-1, 5.5)])
  check(coversCount(angledDefault, p) === 2, "exact inward perpendicular");
const triangle = new Region(stock, [[at(0, 0), at(5, 0), at(4, 3)]]);
const bisected = requireValue(fracturePlate(triangle, at(0, 0)));
for (const p of [at(3, 1), at(4.5, 1.5)])
  check(coversCount(bisected, p) === 2, "exact equal-sided corner bisector");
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
const quadrants = new Set<symbol>();
for (const u of [-1, 1])
  for (const v of [-1, 1]) {
    // Positive and negative coordinates in the authored orthogonal basis.
    const point = (scale: number) =>
      at(1.5 + ((2 * u - v) * scale) / 8, 1 + ((u + 2 * v) * scale) / 8);
    const first = owner(rotated, point(1));
    check(first === owner(rotated, point(2)), "rotated quadrant ownership");
    quadrants.add(first);
  }
check(quadrants.size === 4, "four distinct rotated quadrants");
check(
  star.seams
    .map(({ end }) => [Math.sign(end.x - 1), Math.sign(end.y - 1)].join())
    .join(";") === "1,0;0,1;-1,0;0,-1",
  "seams retain authored ray order",
);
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
const borrowed: Array<{ frame: typeof stock; x: number; y: number }> = [];
class BorrowedRegion extends Region<typeof stock> {
  override get contours() {
    return super.contours.map((loop) =>
      loop.map((point) => {
        const copy = { ...point };
        borrowed.push(copy);
        return copy;
      }),
    );
  }
}
const borrowedPane = new BorrowedRegion(stock, [rectangle(0, 0, 4, 2)]);
const borrowedCuts = [
  requireValue(fracturePlate(borrowedPane, at(2, 1), through(2, 1))),
  requireValue(fracturePlate(borrowedPane, at(0, 0))),
  dividePlate(borrowedPane, at(0, 0), at(4, 2)),
  dividePlate(borrowedPane, at(0, 0), at(3, 1)),
];
let reused = 0;
for (const point of borrowed)
  if (point.x === 0 && point.y === 0 && Reflect.set(point, "x", 2.5)) reused++;
check(reused > 0, "the provider reused its original coordinate buffers");
for (const division of borrowedCuts) {
  const ink = mapCut(front, print, division.parts);
  const owners = ink.survivors({ face: front, local: at(0, 0) });
  check(
    owners.kind === "shared" && owners.choices.length === 2,
    "owned endpoint survives provider reuse",
  );
  for (const choice of owners.choices) {
    const source = ink.sourceAt(choice);
    check(
      !!source &&
        source !== "new surface" &&
        sameSurfacePoint(source, { face: front, local: at(0, 0) }),
      "owned endpoints retain their source correspondence",
    );
  }
  check(
    division.seams.some(
      ({ start, end }) =>
        (start.x === 0 && start.y === 0) || (end.x === 0 && end.y === 0),
    ),
    "published seam retains its endpoint",
  );
}
const obliqueInk = mapCut(front, print, borrowedCuts[3]!.parts);
const exactMark = obliqueInk.survivors({ face: front, local: at(3, 1) });
check(
  exactMark.kind === "shared" && exactMark.choices.length === 2,
  "owned intersections retain exact non-binary coordinates",
);
// A narrow corner still has two positive pieces. The diagonal example also
// checks the bisector theorem, which independent component rounding violates.
for (const [a, b, c] of [
  [at(-1, -1), at(0, 0), at(0, 2 ** -54)],
  [at(0, 0), at(1, 1), at(1, 1 + Number.EPSILON)],
] as const) {
  for (const contour of [
    [a, b, c],
    [c, b, a],
  ]) {
    const triangle = new Region(stock, [contour]);
    const split = requireValue(fracturePlate(triangle, a));
    const halves = split.parts.map(({ region }) => area(region));
    check(
      halves.length === 2 && Math.abs(halves[0]! / halves[1]! - 1) < 1e-14,
      "a narrow corner retains its inward bisector",
    );
  }
}
// The strike may be on the rim or in the interior. Neither the caller's
// original point nor either published wall view may move the partition.
for (const y of [0, 1]) {
  const mark: { frame: typeof stock; x: number; y: number } = {
    frame: stock,
    x: 1,
    y,
  };
  const issued = requireValue(
    fracturePlate(pane, mark, y === 0 ? undefined : cross(1, 0)),
  );
  const ink = mapCut(front, print, issued.parts);
  const before = ink.survivors({ face: front, local: at(1, y) });
  const expectedOwners = y === 0 ? 2 : 4;
  check(
    before.kind === "shared" && before.choices.length === expectedOwners,
    "the strike begins with all expected owners",
  );
  mark.x = 3.25;
  for (const seam of issued.seams) {
    check(!Reflect.set(seam.start, "x", 3.25), "immutable seam start");
    check(!Reflect.set(seam.end, "y", 0.5), "immutable seam end");
  }
  for (const part of issued.parts)
    for (const edge of part.newEdges) {
      check(!Reflect.set(edge.start, "x", 3.25), "immutable directed wall");
      check(!Reflect.set(edge.end, "y", 0.5), "immutable directed wall end");
    }
  for (const part of ink.pieces)
    for (const wall of part.walls) {
      check(!Reflect.set(wall.start, "x", 3.25), "immutable mapped wall start");
      check(!Reflect.set(wall.end, "y", 0.5), "immutable mapped wall end");
    }
  const remapped = mapCut(front, print, issued.parts);
  const after = remapped.survivors({
    face: front,
    local: at(1, y),
  });
  check(
    before.kind === "shared" &&
      after.kind === "shared" &&
      before.choices.length === after.choices.length,
    "published correspondence remains shared after attempted edits",
  );
  for (const choice of after.choices) {
    const original = remapped.sourceAt(choice);
    check(
      !!original &&
        original !== "new surface" &&
        sameSurfacePoint(original, { face: front, local: at(1, y) }),
      "each surviving front retains its original mark",
    );
  }
  check(
    ink.pieces.reduce((count, part) => count + part.walls.length, 0) ===
      issued.seams.length * 2,
    "both directed wall views remain available",
  );
  for (const part of ink.pieces)
    for (const wall of part.walls)
      check(
        ink.sourceAt({ face: wall.face, local: wall.start }) === "new surface",
        "published walls retain their new-surface provenance",
      );
}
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
