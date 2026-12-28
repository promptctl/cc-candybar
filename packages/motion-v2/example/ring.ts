import {
  translatedPartition,
  type Attribute,
  type Face,
  type FacePatch,
  type SurfacePoint,
} from "@promptctl/candymotion";
import { support } from "./anchor.js";
import { lettering } from "./ink.js";

const sheet = Symbol("sheet"),
  pieces = Symbol("pieces");
function face<R extends symbol>(representation: R, name: string): Face<R> {
  return { representation, domain: "face", id: Symbol(name) };
}
const front = face(sheet, "front"),
  back = face(sheet, "removed backing");
const left = face(pieces, "left"),
  right = face(pieces, "right");
const cut = face(pieces, "cut on right");
type Source = SurfacePoint<typeof sheet>;
type Fragment = SurfacePoint<typeof pieces>;
const source = (x: number, y: number): Source => ({
  face: front,
  local: { frame: sheet, x, y },
});
const fragment = (
  face: Face<typeof pieces>,
  x: number,
  y: number,
): Fragment => ({
  face,
  local: { frame: pieces, x, y },
});

// [LAW:locality-or-seam] Only the supplier understands the packed records.
// Each row holds the inherited face index, source x offset and notch start.
const rows = new Float64Array([0, 0, 1, 1, 2, 0]);
const faces = [left, right];
type Patch = FacePatch<typeof sheet, typeof pieces>;
function* records(): IterableIterator<readonly [symbol, Patch]> {
  for (let start = 0; start < rows.length; start += 3) {
    const [index, offset, notch] = rows.subarray(start, start + 3);
    yield [
      faces[index].id,
      {
        origin: source(offset, 0),
        covers: ({ x, y }) =>
          x >= 0 &&
          x <= 2 &&
          y >= 0 &&
          y <= 4 &&
          (y <= 1 || y >= 3 || (notch === 0 ? x >= 1 : x <= 1)),
      },
    ];
  }
  yield [
    cut.id,
    {
      origin: "new surface",
      covers: ({ x, y }) =>
        x === 0 && ((y >= 0 && y <= 1) || (y >= 3 && y <= 4)),
    },
  ];
}
const patches = {
  [Symbol.iterator]: records,
  get(id: symbol) {
    for (const [face, patch] of records()) if (face === id) return patch;
  },
};
const split = translatedPartition(sheet, pieces, patches);

// A host supplies a single cluster and a separately shaped accent.
const cluster = { text: "A\u0301", span: [0, 2] } as const;
const accent = {
  cluster,
  outline: [
    [2, 5],
    [3, 6],
    [3, 5],
  ],
};
const live = { cluster, paint: "gold" };
const captured = { ...live };
const sample = ({ face, local }: Source) => {
  if (face.id !== front.id) throw Error("missing artwork");
  return { ...captured, x: local.x, y: local.y };
};
const draw = (edge: string) =>
  lettering<typeof sheet, typeof pieces, ReturnType<typeof sample> | string>(
    split,
    sample,
    edge,
  );
const ink = draw("black"),
  recolored = draw("red");
const pin = source(3.5, 2),
  seam = source(2, 0.5);
const absent = { ...pin, face: back };
const displayed = { x: 13.5, y: 2 };
const rightSample = fragment(right, displayed.x - 10 - 2, displayed.y);

function samePoint(a: Source, b: Source) {
  return (
    a.face.representation === b.face.representation &&
    a.face.id === b.face.id &&
    a.local.frame === b.local.frame &&
    a.local.x === b.local.x &&
    a.local.y === b.local.y
  );
}
function check() {
  // Every unit square is wholly inside or wholly outside this supplied ring.
  for (const part of faces) {
    let area = 0;
    for (let x = 0.5; x < 2; x++)
      for (let y = 0.5; y < 4; y++)
        if (ink(fragment(part, x, y)) !== undefined) area++;
    if (area !== 6) throw Error("half ring coverage");
  }
  if (
    ink(fragment(right, 0, 2)) !== undefined ||
    ink(fragment(left, 2, 2)) !== undefined ||
    ink(fragment(cut, 0, 2)) !== undefined ||
    split.survivors(source(2, 2)).kind !== "missing"
  )
    throw Error("filled hole");
  for (const read of [ink, recolored]) {
    const pixel = read(rightSample);
    const other = read(fragment(left, 0.5, 2));
    if (
      !pixel ||
      typeof pixel === "string" ||
      pixel.x !== 3.5 ||
      pixel.y !== 2 ||
      pixel.paint !== "gold" ||
      pixel.cluster !== accent.cluster ||
      !other ||
      typeof other === "string" ||
      other.cluster !== pixel.cluster
    )
      throw Error("captured lettering");
    const inherited = read(fragment(right, 0, 0.5));
    if (!inherited || typeof inherited === "string" || inherited.x !== 2)
      throw Error("inherited seam");
  }
  const edge = fragment(cut, 0, 0.5);
  if (ink(edge) !== "black" || recolored(edge) !== "red")
    throw Error("cut appearance");

  const unique = support(pin, split);
  if (
    !unique.split ||
    unique.anchor.face.id !== right.id ||
    unique.anchor.local.x !== 1.5 ||
    unique.anchor.local.y !== 2
  )
    throw Error("right anchor");
  if (split.survivors(absent).kind !== "missing") throw Error("removed face");
  const shared = split.survivors(seam);
  if (
    shared.kind !== "shared" ||
    shared.choices.length !== 2 ||
    !shared.choices.some((p) => p.face.id === left.id && p.local.x === 2)
  )
    throw Error("shared anchor");
  for (const location of [seam, absent]) {
    const held = support(location, split);
    if (held.split || !samePoint(held.anchor, location))
      throw Error("unresolved support");
  }
  const unmapped = support(pin, undefined);
  if (unmapped.split || !samePoint(unmapped.anchor, pin))
    throw Error("absent mapping");
  const chosen = support(seam, split, right);
  if (
    !chosen.split ||
    chosen.anchor.face.id !== right.id ||
    chosen.anchor.local.x !== 0
  )
    throw Error("selected support");
}
check();
const first = rows.slice(0, 3);
rows.copyWithin(0, 3);
rows.set(first, 3);
if (rows[1] !== 2 || rows[4] !== 0) throw Error("record relocation");
// Only the provider moves the origin. Both queries must see the same revision.
rows[1] = 4;
const moved = split.sourceAt(rightSample);
if (
  !moved ||
  moved === "new surface" ||
  moved.local.x !== 5.5 ||
  split.survivors(pin).kind !== "missing"
)
  throw Error("stale face data");
rows[1] = 2;
live.paint = "blue";
live.cluster = { ...cluster };
check();

// [LAW:types-are-the-program] Two borrowed corner values share one position.
const uv = new Float32Array([0, 0, 1, 0]);
const corners = { representation: sheet, domain: "corner" } as const;
type Corner = typeof corners & {
  point: Source["local"];
  face: Face<typeof sheet>;
  slot: number;
};
const artwork: Attribute<Corner, Float32Array> = {
  ...corners,
  read: ({ slot }) => uv.subarray(2 * slot, 2 * slot + 2),
};
const a: Corner = { ...corners, point: seam.local, face: front, slot: 0 };
const b: Corner = { ...a, face: back, slot: 1 };
const u = artwork.read(a),
  v = artwork.read(b);
if (
  u[0] !== 0 ||
  v[0] !== 1 ||
  u.buffer !== uv.buffer ||
  v.buffer !== uv.buffer
)
  throw Error("borrowed corners");
const shade: Attribute<Face<typeof sheet>, number> = {
  representation: sheet,
  domain: "face",
  read: (f) => (f.id === front.id ? 7 : 8),
};
const converted: Attribute<Corner, number> = {
  ...corners,
  read: (c) => shade.read(c.face),
};
if (converted.read(a) !== 7 || converted.read(b) !== 8)
  throw Error("face lookup");
// @ts-expect-error Face shade needs explicit conversion.
const mismatch: typeof converted = shade;
// @ts-expect-error Coordinates alone do not name a side.
const location: Fragment = rightSample.local;
// @ts-expect-error A source face cannot use result coordinates.
const mixed: Source = { face: front, local: rightSample.local };
// @ts-expect-error A body alone names no material point.
const body: Source = { id: Symbol("body") };
// @ts-expect-error Reverse lookup can return uncovered or newly exposed material.
const always: Source = split.sourceAt(rightSample);
// @ts-expect-error A survivor requires disambiguation.
const unchecked = split.survivors(seam).value;
// @ts-expect-error A result selection cannot be used as source input.
const wrong: Parameters<typeof split.survivors>[0] = rightSample;

// Widening loses static identity. A face ID can recur in a later representation.
const replacement = Symbol("replacement");
const dynamic = translatedPartition<symbol, symbol>(
  sheet,
  pieces,
  new Map([[right.id, { origin: source(2, 0), covers: () => true }]]),
);
const replaced = { ...right, representation: replacement };
function refused(read: () => unknown) {
  try {
    read();
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
  throw Error("accepted a foreign representation");
}
refused(() => dynamic.sourceAt({ ...rightSample, face: replaced }));
refused(() =>
  dynamic.survivors({ ...pin, local: { ...pin.local, frame: replacement } }),
);
const alternate = translatedPartition<
  typeof sheet,
  typeof pieces | typeof replacement
>(
  sheet,
  pieces,
  new Map([[right.id, { origin: source(2, 0), covers: () => true }]]),
);
refused(() =>
  alternate.sourceAt({
    face: { ...right, representation: replacement },
    local: { ...rightSample.local, frame: replacement },
  }),
);
const wrongOrigin = translatedPartition<symbol, symbol>(
  sheet,
  pieces,
  new Map([
    [
      right.id,
      {
        origin: { ...pin, local: { ...pin.local, frame: replacement } },
        covers: () => true,
      },
    ],
  ]),
);
refused(() => wrongOrigin.sourceAt(rightSample));
refused(() => wrongOrigin.survivors(pin));
const foreignChoice = support<typeof sheet, symbol>(
  seam,
  { survivors: split.survivors },
  replaced,
);
if (foreignChoice.split) throw Error("foreign anchor choice");

// A captured location may be supplied by accessors over borrowed storage.
let faceReads = 0,
  localReads = 0;
function borrowed<R extends symbol>(point: SurfacePoint<R>): SurfacePoint<R> {
  return {
    get face() {
      faceReads++;
      return point.face;
    },
    get local() {
      localReads++;
      return point.local;
    },
  };
}
const selected = translatedPartition(
  sheet,
  pieces,
  new Map([
    [
      right.id,
      { origin: borrowed<typeof sheet>(source(2, 0)), covers: () => true },
    ],
  ]),
);
const original = selected.sourceAt(borrowed<typeof pieces>(rightSample));
const found = selected.survivors(borrowed<typeof sheet>(pin));
if (
  !original ||
  original === "new surface" ||
  original.local.x !== 3.5 ||
  found.kind !== "unique" ||
  found.value.local.x !== 1.5 ||
  faceReads !== 4 ||
  localReads !== 4
)
  throw Error("reading the same location twice");

// A provider may move one borrowed view between different material faces.
let current = front;
const cursor: Face<typeof sheet> = {
  representation: sheet,
  domain: "face",
  get id() {
    return current.id;
  },
};
const row: Patch = {
  origin: { face: cursor, local: source(0, 0).local },
  covers: () => true,
};
const stacked = translatedPartition(sheet, pieces, {
  get(id) {
    current = id === left.id ? front : back;
    return row;
  },
  *[Symbol.iterator]() {
    current = front;
    yield [left.id, row] as const;
    current = back;
    yield [right.id, row] as const;
  },
});
const located = stacked.sourceAt(fragment(left, 0.5, 0.5));
if (!located || located === "new surface") throw Error("front sample");
const owner = stacked.survivors(located);
if (
  owner.kind !== "unique" ||
  owner.value.face.id !== left.id ||
  located.face.id !== front.id
)
  throw Error("borrowed face moved");
current = front;
if (stacked.survivors({ face: cursor, local: pin.local }).kind !== "unique")
  throw Error("borrowed input moved during traversal");

let activeFace = left;
const cursorChoice: Face<typeof pieces> = {
  representation: pieces,
  domain: "face",
  get id() {
    return activeFace.id;
  },
};
const movingRows = translatedPartition(sheet, pieces, {
  get: patches.get,
  *[Symbol.iterator]() {
    for (const part of faces) {
      activeFace = part;
      const data = patches.get(part.id);
      if (data) yield [part.id, data] as const;
    }
  },
});
const requested = support(seam, movingRows, cursorChoice);
if (!requested.split || requested.anchor.face.id !== left.id)
  throw Error("choice drift");
activeFace = left;
const movingPin: Source = {
  face: front,
  local: {
    frame: sheet,
    get x() {
      return activeFace === left ? 2 : 3;
    },
    y: 0.5,
  },
};
const refusedPin = support(movingPin, movingRows);
if (refusedPin.split || !samePoint(refusedPin.anchor, seam))
  throw Error("refused anchor drift");
