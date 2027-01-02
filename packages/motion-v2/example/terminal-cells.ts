import {
  fitCells,
  cellSourcesAt,
  sampleInkPatch,
  cut,
  mapCut,
  centroid,
  area,
  locate,
  type FontPatch,
  type InkVertex,
  type TerminalFont,
  type TextSpan,
  type SurfacePoint,
  type CellGrid,
} from "@promptctl/candymotion";
import { at, front, type mark, plate } from "./plate.js";
import { lettering } from "./ink.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
export const text = " e\u0301AA界";
const accent = Symbol("accent"),
  first = Symbol("first A"),
  second = Symbol("second A"),
  wide = Symbol("wide");
export const spans: readonly TextSpan[] = [
  { start: 0, end: 1, action: undefined },
  { start: 1, end: 3, action: accent },
  { start: 3, end: 4, action: first },
  { start: 4, end: 5, action: second },
  { start: 5, end: 6, action: wide },
];
export const grid: CellGrid = {
  columns: 6,
  width: 8,
  height: 16,
  baseline: 12,
  cells: (c) => (c.text === "界" ? 2 : 1),
};
const v = (x: number, y: number, u = x, v = y): InkVertex => ({ x, y, u, v });
const tri = (
  artwork: string,
  a: InkVertex,
  b: InkVertex,
  c: InkVertex,
): FontPatch => ({ artwork, vertices: [a, b, c] });
let live = true;
const font: TerminalFont = {
  shape(_text, clusters) {
    check(live, "retired font");
    return {
      requestedFont: "test face",
      ascent: 10,
      descent: 3,
      clusters: clusters
        .map((c) => ({
          start: c.start,
          end: c.end,
          font: c.text === "界" ? "fallback face" : "test face",
          advance: c.text === "界" ? 16 : 8,
          patches:
            c.text === " "
              ? []
              : c.text === "e\u0301"
                ? [
                    tri("base", v(0, -8), v(7, -8), v(0, 2)),
                    tri("accent", v(2, -12), v(5, -12), v(4, -9)),
                  ]
                : [
                    // The sloping edge extends past the cell; clipping interpolates UV.
                    tri(
                      "left",
                      v(-2, -10, 0, 0),
                      v(10, -10, 1, 0),
                      v(0, 4, 0, 1),
                    ),
                    tri(
                      "right",
                      v(0, 4, 9, 9),
                      v(10, -10, 9, 8),
                      v(8, 4, 8, 9),
                    ),
                  ],
        }))
        .reverse(),
    };
  },
};
const layout = fitCells(text, spans, grid, font);
live = false;
const [blank, e, a, b, wideCell] = layout.clusters;
check(
  blank?.column === 0 &&
    blank.bounds === undefined &&
    blank.patches.length === 0,
  "blank allocation",
);
check(
  e?.start === 1 &&
    e.end === 3 &&
    e.column === 1 &&
    e.baseline === 12 &&
    e.advance === 8,
  "accent allocation",
);
check(
  e.patches.some((p) => p.artwork === "base") &&
    e.patches.some((p) => p.artwork === "accent"),
  "separate accent ink",
);
check(
  a?.column === 2 &&
    a.action === first &&
    b?.column === 3 &&
    b.action === second &&
    a.action !== b.action,
  "distinct actions after reordered shaping",
);
check(
  cellSourcesAt(layout, 18, 4)[0]?.action === first &&
    cellSourcesAt(layout, 26, 4)[0]?.action === second,
  "ink lookup preserves the two source actions after reordered shaping",
);
check(
  wideCell?.column === 4 &&
    wideCell.columns === 2 &&
    wideCell.font === "fallback face",
  "wide fallback",
);
check(
  a.bounds &&
    a.bounds.x === 16 &&
    a.bounds.y >= 0 &&
    a.bounds.x + a.bounds.width <= 24,
  "clipped actual bounds",
);
check(
  !layout.clusters.some((c) => c.patches.some((p) => sampleInkPatch(p, 0, 0))),
  "empty first raster row",
);
check(
  a.patches.some((p) => p.vertices.some((v) => v.x === 16 && v.u > 0)),
  "sloping edge interpolates artwork",
);
{
  const first = v(0, 0),
    second = v(4, 0, 1, 0),
    third = v(0, 4, 0, 1);
  let reads = 0;
  const rotating: FontPatch = {
    artwork: "triangle",
    get vertices(): FontPatch["vertices"] {
      return reads++ % 2 ? [second, third, first] : [first, second, third];
    },
  };
  for (const x of [0, 1]) {
    const sample = sampleInkPatch(rotating, x, 0);
    check(
      sample?.u === x / 4 && sample.v === 0,
      "weights used a different vertex order",
    );
  }
}
const sameCorner = [
  tri("one", v(0, 0, 1, 2), v(1, 0), v(0, 1)),
  tri("two", v(0, 0, 7, 8), v(1, 0), v(0, 1)),
];
check(
  sampleInkPatch(sameCorner[0]!, 0, 0)?.u === 1 &&
    sampleInkPatch(sameCorner[1]!, 0, 0)?.u === 7,
  "coincident corners retain artwork",
);
check(
  e.patches.some((p) => p.artwork === "accent") && b.action === second,
  "retained after font retirement",
);

// Direct vector artwork has material coordinates and no text or cell dependency.
const parts = cut(plate, at(2, 0), at(2, 4));
check(
  parts.length === 2 && parts.every((p) => area(p.region) === 6),
  "ring split",
);
const output = Symbol("placed");
const mapping = mapCut(front, output, parts.slice().reverse(), (r) => ({
  frame: output,
  x: centroid(r).x > 2 ? 10 : 0,
  y: 0,
}));
const right = mapping.pieces.find(
  (p) => locate(p.region, at(3.5, 2)) === "material",
);
check(right, "right piece");
const target: SurfacePoint<typeof output> = {
  face: right.front,
  local: { frame: output, x: 13.5, y: 2 },
};
const original = mapping.sourceAt(target);
check(
  original &&
    original !== "new surface" &&
    original.local.x === 3.5 &&
    original.local.y === 2,
  "inverse artwork",
);
let artworkLive = true;
function captureArtwork() {
  check(artworkLive, "retired artwork");
  // The captured operation owns immutable material and its coordinate rule.
  return (p: ReturnType<typeof mark>) =>
    locate(plate, p.local) === "material" ? p.local.x : undefined;
}
const source = captureArtwork();
const sample = lettering(mapping, source, 99);
check(sample(target) === 3.5, "inherited ink");
const wall = right.walls.find(
  (w) =>
    Math.min(w.start.y, w.end.y) < 0.5 && Math.max(w.start.y, w.end.y) > 0.5,
);
check(wall, "lower cut wall");
const wallPoint: SurfacePoint<typeof output> = {
  face: wall.face,
  local: { frame: output, x: 12, y: 0.5 },
};
check(
  mapping.sourceAt(wallPoint) === "new surface" && sample(wallPoint) === 99,
  "unprinted cut wall",
);
check(locate(plate, at(2, 2)) === "void", "hole");
const capturedInk = sample(target);
artworkLive = false;
check(
  capturedInk === 3.5 &&
    sample(target) === 3.5 &&
    sample(wallPoint) === 99 &&
    e.patches.length > 0,
  "retained artwork",
);

// A single shaped ligature can cover two logical cells with different actions.
const ligature: TerminalFont = {
  shape: (_text, clusters) => ({
    requestedFont: "ligature",
    ascent: 10,
    descent: 2,
    clusters: [
      {
        start: clusters[0]!.start,
        end: clusters[1]!.end,
        font: "ligature",
        advance: 12,
        patches: [tri("joined", v(0, -10), v(16, -10), v(0, 2))],
      },
    ],
  }),
};
const ligatureSpans = [
  { start: 0, end: 1, action: first },
  { start: 1, end: 2, action: second },
];
for (const columns of [1, 2]) {
  const joined = fitCells("fi", ligatureSpans, { ...grid, columns }, ligature);
  const [f, i] = joined.clusters;
  check(
    f?.shaping.end === 2 &&
      f.shaping.advance === 12 &&
      f.advance === 6 &&
      i?.shaping.start === 0 &&
      i.advance === 6 &&
      i.action === second,
    "ligature metrics",
  );
  check(
    cellSourcesAt(joined, 2, 4)[0]?.action === first,
    "first ligature cell",
  );
  check(
    cellSourcesAt(joined, columns === 1 ? 1 : 9, columns === 1 ? 18 : 3)[0]
      ?.action === second,
    "second ligature cell",
  );
}

function withInk(patches: readonly FontPatch[]) {
  return fitCells("fi", ligatureSpans, grid, {
    shape: (...args) => {
      const run = ligature.shape(...args);
      return { ...run, clusters: [{ ...run.clusters[0]!, patches }] };
    },
  });
}
function atEdge(patch: FontPatch, x: number, y: number, hits: number) {
  const fitted = withInk([patch]);
  const sources = cellSourcesAt(fitted, x, y);
  check(sources.length === hits, "source count at ink edge");
  for (const [index, cluster] of fitted.clusters.entries()) {
    const painted = cluster.patches.some((p) => sampleInkPatch(p, x, y));
    check(painted === index < hits, "direct patch at ink edge");
    if (painted)
      check(
        sources[index]?.action === ligatureSpans[index]!.action,
        "ink owner",
      );
  }
}
// The top of this slope at the split is exactly 4/5, between adjacent doubles.
for (const reverse of [false, true]) {
  const slope = (b: InkVertex, c: InkVertex) =>
    tri("joint", v(0, -12), reverse ? c : b, reverse ? b : c);
  const cap = slope(v(9, -12), v(4, -8));
  atEdge(cap, 8, 0.7999999999999999, 2);
  atEdge(cap, 8, 0.8, 0);
  atEdge(slope(v(13, -12), v(3.8125, -4)), 8, 2, 2);
}
const narrow = tri("edge", v(0.4, -12), v(1.7, -12), v(1.7, -11));
atEdge(narrow, 1.7, 0.5, 1);
let reads = 0;
const borrowed: FontPatch = {
  artwork: narrow.artwork,
  get vertices() {
    if (++reads > 1) throw Error("borrow read twice");
    return narrow.vertices;
  },
};
const authored = Object.assign([borrowed], { map: () => [] });
check(
  cellSourcesAt(withInk(authored), 1, 0.25)[0]?.action === first && reads === 1,
  "capture the declared patch once",
);
let refused = false;
try {
  withInk(new Array<FontPatch>(1));
} catch {
  refused = true;
}
check(refused, "a missing patch is not a blank");

let asyncRefused = false;
try {
  fitCells("fi", ligatureSpans, grid, {
    // @ts-expect-error Synchronous fitting cannot retain a pending run.
    async shape() {
      throw Error("late font failure");
    },
  });
} catch (error) {
  asyncRefused = error instanceof TypeError;
}
check(asyncRefused, "a pending font cannot publish a fit");

const run = ligature.shape("fi", [
  { start: 0, end: 1, text: "f" },
  { start: 1, end: 2, text: "i" },
]);
let pendingRefused = false;
try {
  fitCells("fi", ligatureSpans, grid, {
    shape: () =>
      Object.assign(Promise.reject(Error("pending with metrics")), run),
  });
} catch (error) {
  pendingRefused = error instanceof TypeError;
}
check(pendingRefused, "metrics cannot turn pending work into a fit");
const supplied = fitCells("fi", ligatureSpans, grid, {
  shape: () => ({
    ...run,
    get then(): never {
      throw Error("unrelated metadata");
    },
  }),
});
check(
  cellSourcesAt(supplied, 2, 4)[0]?.action === first,
  "synchronous provider owns its unrelated fields",
);
