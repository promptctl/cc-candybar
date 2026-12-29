import {
  translatedPartition,
  sameSurfacePoint,
  type Attribute,
  type Face,
  type SurfacePoint,
} from "@promptctl/candymotion";
import { support } from "./anchor.js";
import { lettering } from "./ink.js";

import {
  sheet,
  pieces,
  front,
  back,
  left,
  right,
  cut,
  source,
  fragment,
  rows,
  faces,
  patches,
  split,
  type Source,
  type Fragment,
  type Patch,
} from "./partition.js";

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
    if (held.split || !sameSurfacePoint(held.anchor, location))
      throw Error("unresolved support");
  }
  const unmapped = support(pin, undefined);
  if (unmapped.split || !sameSurfacePoint(unmapped.anchor, pin))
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
void (shade satisfies typeof converted);
// @ts-expect-error Coordinates alone do not name a side.
void (rightSample.local satisfies Fragment);
// @ts-expect-error A source face cannot use result coordinates.
void ({ face: front, local: rightSample.local } satisfies Source);
// @ts-expect-error A body alone names no material point.
void ({ id: Symbol("body") } satisfies Source);
// @ts-expect-error Reverse lookup can return uncovered or newly exposed material.
void (split.sourceAt(rightSample) satisfies Source);
// @ts-expect-error A survivor requires disambiguation.
void split.survivors(seam).value;
// @ts-expect-error A result selection cannot be used as source input.
void (rightSample satisfies Parameters<typeof split.survivors>[0]);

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
if (sameSurfacePoint(pin, rightSample)) throw Error("different frames");
const mixed = { face: front, local: rightSample.local };
// @ts-expect-error The second point must carry its own face's coordinates.
refused(() => sameSurfacePoint(pin, mixed));
// @ts-expect-error The same requirement applies to the first point.
refused(() => sameSurfacePoint(mixed, pin));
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
if (refusedPin.split || !sameSurfacePoint(refusedPin.anchor, seam))
  throw Error("refused anchor drift");
