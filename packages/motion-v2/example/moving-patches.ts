import {
  Region,
  area,
  cornerPatch,
  cut,
  inheritSurface,
  locate,
  mapCut,
  perspective,
  rasterFace,
  rasterPicture,
  RasterUpload,
  sampleInkPatch,
  type Face,
  type FontPatch,
  type PlacedFace,
  type Point,
  type SurfacePoint,
} from "@promptctl/candymotion";

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}
function refuses(action: () => unknown) {
  try {
    action();
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
  throw Error("invalid sample accepted");
}

const paper = Symbol("map");
const at = (x: number, y: number): Point<typeof paper> => ({
  frame: paper,
  x,
  y,
});
const sheet = new Region(paper, [
  [at(0, 0), at(6, 0), at(6, 5), at(0, 5)],
  [at(2, 2), at(2, 3), at(3, 3), at(3, 2)],
]);
const face: Face<typeof paper> = {
  id: Symbol(),
  domain: "face",
  representation: paper,
};
type Mark = SurfacePoint<typeof paper>;
const view = Symbol("overhead");
const px = (value: number) => ({ unit: "px" as const, value });
const plane = {
  frame: paper,
  origin: [8, 2, 4],
  u: [0, 1, 0],
  v: [-1, 0, 0],
} as const;
const size = { width: 24, height: 24 };
const tone = (x: number) => (x >= 4 ? 220 : 70);

function trim(reverse: boolean) {
  const order = <T>(rows: readonly T[]) =>
    reverse ? rows.slice().reverse() : rows;
  const first = mapCut(face, paper, order(cut(sheet, at(3, 5), at(6, 2))));
  const kept = first.pieces.find(
    (part) => locate(part.region, at(1, 1)) === "material",
  )!;
  // The map has turned a quarter turn. World X = 7 now runs along local Y = 1.
  const second = mapCut(
    kept.front,
    paper,
    order(cut(kept.region, at(0, 1), at(6, 1))),
  );
  const part = second.pieces.find(
    (part) => locate(part.region, at(4, 2)) === "material",
  )!;
  check(area(part.region) === 18.5, "lost cut or aperture");
  function transfer<T>(read: (m: Mark) => T, edge: T) {
    return inheritSurface(second, inheritSurface(first, read, edge), edge);
  }
  return { second, part, transfer };
}

// A gauge can follow the original mark without any camera or raster.
for (const reverse of [false, true]) {
  const { second, part, transfer } = trim(reverse);
  let reads = 0;
  const gauge = transfer(({ face: source, local }) => {
    check(source.id === face.id, "measurement changed sheet");
    reads++;
    return local.x * 2 + local.y;
  }, -1);
  const seam = at(4.5, 1);
  const mark = { face: part.front, local: seam };
  const origin = second.sourceAt(mark);
  check(
    origin &&
      origin !== "new surface" &&
      second.survivors(origin).kind === "shared",
    "lost seam choice",
  );
  check(
    gauge(mark) === 10 &&
      gauge({ face: part.walls[0]!.face, local: seam }) === -1,
    "front and wall mixed",
  );
  check(
    gauge({ face: part.front, local: at(2.5, 2.5) }) === undefined &&
      reads === 1,
    "sampled missing material",
  );

  const placed: PlacedFace<typeof paper> = {
    face: part.front,
    region: part.region,
    plane,
  };
  for (const shift of [0, 2]) {
    const camera = perspective(view, [shift, 0, 0], {
      width: px(24),
      height: px(24),
      focalLength: px(4),
    });
    const tile = {
      frame: view,
      x: 14 - shift,
      y: 3,
      width: 7,
      height: 9,
    } as const;
    const samples: Array<Point<typeof paper>> = [];
    const paint = transfer(({ local }) => {
      samples.push(local);
      return tone(local.x);
    }, 35);
    const ink = new RasterUpload(rasterFace(camera, tile, placed, paint));
    const picture = rasterPicture(view, { x: 0, y: 0, scale: 1 }, size, [
      {
        ink,
        destination: { x: 0, y: 0 },
        blend: "replace nonzero",
        targets: [],
      },
    ]);
    ink.dispose();
    const pixels = picture.pixels();
    const read = (x: number, y: number) => pixels[y * 24 + x - shift];
    // [LAW:verifiable-goals] Invert (8-y, x+2) by hand at pixel centres.
    // A source-aligned crop at the same offset in the bounding box reads 70.
    check(
      read(17, 5) === 220 &&
        tone(5.5 - 3) === 70 &&
        samples.some((p) => p.x === 4.5 && p.y === 2.5),
      "turned print",
    );
    check(
      read(17, 8) === 70 &&
        read(17, 7) === 0 &&
        read(16, 4) === 0 &&
        read(19, 5) === 0,
      "tone, hole, bevel or trim",
    );
    check(
      samples.length === pixels.filter(Boolean).length,
      "sampled outside coverage",
    );
    const one = {
      frame: view,
      x: 17 - shift,
      y: 5,
      width: 1,
      height: 1,
    } as const;
    let count = 0;
    const single = rasterFace(camera, one, placed, (p) => {
      count++;
      return paint(p);
    });
    check(
      single.pixels[0] === 220 && count === 1,
      "work exceeded requested tile",
    );
    check(
      rasterFace(camera, one, placed, () => undefined).pixels[0] === 0,
      "absent ink",
    );
    check(
      rasterFace(camera, { ...one, x: -1 }, placed, paint).pixels[0] === 0 &&
        samples.length === pixels.filter(Boolean).length + 1,
      "outside viewport",
    );
    refuses(() => rasterFace(camera, one, placed, () => 256));
    const elsewhere = Symbol("second view");
    refuses(() =>
      // @ts-expect-error Tiles belong to a particular camera frame.
      rasterFace(camera, { ...one, frame: elsewhere }, placed, paint),
    );
    refuses(() =>
      rasterFace(
        camera,
        one,
        // @ts-expect-error The plane and the face must share a material frame.
        { ...placed, plane: { ...plane, frame: elsewhere } },
        paint,
      ),
    );
    refuses(() =>
      // @ts-expect-error A delayed result cannot become a completed pixel.
      rasterFace(camera, one, placed, async () => {
        throw Error("late ink");
      }),
    );
  }
}

// Exactly one third along the sloped edge. Rounding the local X loses
// coverage entirely. Rounding the weights first yields U just below 1/2.
const patch = (scale: number): FontPatch => ({
  artwork: "fold",
  vertices: [
    { x: 0, y: 0, u: 5 / 8, v: 1 },
    { x: scale, y: 3 * scale, u: 1 / 4, v: 1 },
    { x: 2 * scale, y: 0, u: 0, v: 0 },
  ],
});
const camera = perspective(view, [0, 1, 0], {
  width: px(3),
  height: px(3),
  focalLength: px(3),
});
const flat = {
  frame: paper,
  origin: [0, 0, 1],
  u: [1, 0, 0],
  v: [0, 1, 0],
} as const;
const tile = { frame: view, x: 2, y: 1, width: 1, height: 1 } as const;
const point = camera
  .ray({ frame: view, x: 2.5, y: 1.5 })!
  .intersect(flat)!.local;
check(
  sampleInkPatch(patch(1), point.x, point.y) === undefined,
  "rounded point is outside",
);
check(sampleInkPatch(patch(3), 1, 3)?.u === 0.5, "rounded grid weights");
// Indexed corners remain paired even if the collection's iterator
// would choose a different traversal on a second visit.
const [a, b, c] = patch(1).vertices;
let traversals = 0;
const rows = Object.assign([a, b, c] as const, {
  *[Symbol.iterator]() {
    yield* ++traversals === 1 ? [a, b, c] : [b, a, c];
  },
});
check(
  sampleInkPatch({ artwork: "label", vertices: rows }, 0, 0)?.u === 5 / 8,
  "position separated from its corner value",
);
const mesh = cornerPatch(face, [at(0, 0), at(1, 3), at(2, 0)], {
  representation: paper,
  domain: "corner",
  read: ({ index }) => patch(1).vertices[index],
});
check(
  mesh.sample(point)?.u === 0.5 &&
    mesh.sample(at(point.x, point.y)) === undefined,
  "corner and print disagree",
);
let xReads = 0,
  yReads = 0;
const borrowed = {
  ...point,
  get x() {
    xReads++;
    return point.x;
  },
  get y() {
    yReads++;
    return point.y;
  },
};
check(
  sampleInkPatch(patch(1), borrowed)?.u === 0.5 && xReads === 1 && yReads === 1,
  "borrowed exact sample",
);
const print = ({ local }: Mark) =>
  sampleInkPatch(patch(1), local)?.u === 0.5 ? 205 : 0;
const { part, transfer } = trim(false);
const intact = rasterFace(
  camera,
  tile,
  { face, plane: flat, region: sheet },
  print,
);
const trimmed = rasterFace(
  camera,
  tile,
  { face: part.front, plane: flat, region: part.region },
  transfer(print, 0),
);
check(
  intact.pixels[0] === 205 && trimmed.pixels[0] === 205,
  "exact ink after two cuts",
);
