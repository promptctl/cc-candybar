import {
  beginRefit,
  emptyFit,
  finishRefit,
  fitCells,
  livePlacement,
  picture,
  pictureSurface,
  Region,
  type CellGrid,
  type Face,
  type FitItem,
  type PlacedCluster,
  type TerminalFont,
  type TextSpan,
} from "@promptctl/candymotion";

const px = (value: number) => ({ unit: "px" as const, value });
export function corners<R extends symbol>(
  frame: R,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  return [
    { frame, x, y },
    { frame, x: x + w, y },
    { frame, x: x + w, y: y + h },
    { frame, x, y: y + h },
  ];
}

const spans: readonly TextSpan[] = [
  { start: 0, end: 1, action: undefined },
  { start: 1, end: 3, action: Symbol("accent") },
  { start: 3, end: 4, action: Symbol("first A") },
  { start: 4, end: 5, action: Symbol("second A") },
  { start: 5, end: 6, action: Symbol("wide") },
];
const font: TerminalFont = {
  shape(_text, clusters) {
    return {
      requestedFont: "mono",
      ascent: 10,
      descent: 2,
      clusters: clusters.map((c) => ({
        start: c.start,
        end: c.end,
        font: c.text === "界" ? "cjk" : "mono",
        advance: c.text === "界" ? 16 : 8,
        patches:
          c.text === " "
            ? []
            : [
                {
                  artwork: c.text,
                  vertices: [
                    { x: 0, y: -9, u: 0, v: 0 },
                    { x: c.text === "界" ? 15 : 7, y: -9, u: 1, v: 0 },
                    { x: 0, y: 2, u: 0, v: 1 },
                  ] as const,
                },
              ],
      })),
    };
  },
};
const baseGrid: CellGrid = {
  columns: 6,
  width: 8,
  height: 16,
  baseline: 12,
  cells: (c) => (c.text === "界" ? 2 : 1),
};

export function createCardView<V extends symbol, R extends symbol>(
  view: V,
  frame: R,
) {
  const face: Face<R> = {
    representation: frame,
    domain: "face",
    id: Symbol("card front"),
  };
  const region = new Region(frame, [corners(frame, -1, -1, 2, 2)]);
  const clip = new Region(view, [corners(view, 0, 0, 200, 120)]);
  const surface = pictureSurface<V, R, symbol>(view);
  const image = picture(
    view,
    { x: 100, y: 0, scale: 2 },
    clip,
    {
      eye: [0, 0, 0],
      viewport: { width: px(200), height: px(120), focalLength: px(100) },
    },
    [
      {
        face,
        region,
        plane: {
          frame,
          origin: [0, 0, 4],
          u: [1, 0, 0],
          v: [0, 1, 0],
        },
        rule: { kind: "surface", action: undefined },
      },
    ],
  );
  if (!surface.complete(surface.submit(image)))
    throw Error("card picture did not complete");
  return { face, surface };
}

export function createLineView<V extends symbol, R extends symbol>(
  view: V,
  frame: R,
) {
  const sources = Array.from({ length: 5 }, () => Symbol("token"));
  const face: Face<R> = {
    representation: frame,
    domain: "face",
    id: Symbol("wide token face"),
  };
  const region = new Region(frame, [corners(frame, 0, 0, 16, 16)]);
  const clip = new Region(view, [corners(view, 0, 0, 200, 120)]);
  const surface = pictureSurface<V, R, symbol>(view);
  function fitLine(columns: number): Array<FitItem<PlacedCluster>> {
    const grid: CellGrid = { ...baseGrid, columns };
    const layout = fitCells(" e\u0301AA界", spans, grid, font);
    return layout.clusters.map((ink, index) => ({
      source: sources[index]!,
      destination: { x: ink.column * grid.width, y: ink.row * grid.height },
      ink,
    }));
  }
  function paintAt(destX: number, destY: number) {
    const img = picture(
      view,
      { x: 0, y: 0, scale: 1 },
      clip,
      {
        eye: [0, 0, 0],
        viewport: { width: px(200), height: px(120), focalLength: px(100) },
      },
      [
        {
          face,
          region,
          plane: {
            frame,
            origin: [destX - 100, 60 - destY, 100],
            u: [1, 0, 0],
            v: [0, -1, 0],
          },
          rule: { kind: "surface", action: undefined },
        },
      ],
    );
    if (!surface.complete(surface.submit(img)))
      throw Error("line picture did not complete");
  }
  let fit = emptyFit<PlacedCluster>();
  function refit(columns: number) {
    const started = beginRefit(fit);
    const done = finishRefit(
      started,
      started.request,
      fitLine(columns),
      (v) => v,
    );
    if (done.kind !== "fitted") throw Error("line refit failed");
    fit = done.fit;
    const wide = fit.placements[4]!;
    paintAt(wide.destination.x, wide.destination.y);
    return wide;
  }
  const initialWide = refit(6);
  return {
    face,
    surface,
    initialDestination: initialWide.destination,
    refitTo(columns: number) {
      refit(columns);
      return livePlacement(fit, initialWide.identity)?.destination;
    },
  };
}
