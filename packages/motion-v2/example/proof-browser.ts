import {
  beginRefit,
  colourTransform,
  compositeInk,
  emptyFit,
  finishRefit,
  fitCells,
  linearRGB,
  sampleInkPatch,
  straightInk,
  type PlacedCluster,
  type TerminalFont,
  type Refitted,
  type LinearRGB,
} from "@promptctl/candymotion";
import type { PrintProjection } from "./ink-exposure.js";

export interface Projections {
  readonly left: readonly PrintProjection[];
  readonly right: readonly PrintProjection[];
}
const display = colourTransform("srgb");
const black = linearRGB(0, 0, 0),
  white = linearRGB(1, 1, 1);
const side = 32;
function surface() {
  const context = document
    .createElement("canvas")
    .getContext("2d", { willReadFrequently: true });
  if (!context) throw Error("missing proof surface");
  return context;
}

// A raster font supplies unit pixel tiles. Two triangles can share the
// sample point on a diagonal. Take the coverage of that tile only once.
function raster(cluster: PlacedCluster) {
  const pixels = new Uint8Array(side * side);
  for (const patch of cluster.patches) {
    const x = Math.min(...patch.vertices.map((p) => p.x));
    const y = Math.min(...patch.vertices.map((p) => p.y));
    const sample = sampleInkPatch(patch, x + 0.5, y + 0.5);
    if (sample)
      pixels[y * side + x] = Number(sample.artwork.slice("coverage:".length));
  }
  return pixels;
}

function paint(
  context: CanvasRenderingContext2D,
  cluster: PlacedCluster,
  projection: PrintProjection,
  background: LinearRGB = black,
  opacity = 1,
) {
  const { width, height, scale, clipRight, mapped } = projection;
  const x0 = Math.round(projection.x) - (side * scale) / 2,
    y0 = Math.round(projection.y) - (side * scale) / 2;
  const ground = straightInk(background, 1),
    ink = straightInk(mapped, opacity);
  const pixels = raster(cluster);
  context.canvas.width = width;
  context.canvas.height = height;
  const image = context.createImageData(width, height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const u = Math.floor((x - x0) / scale),
        v = Math.floor((y - y0) / scale);
      const coverage =
        u >= 0 && v >= 0 && u < side && v < side
          ? pixels[v * side + u]! / 255
          : 0;
      const composed = compositeInk(ground, [
        { ink, coverage, inside: x < clipRight },
      ]);
      const { r, g, b } = display.convert(composed.colour);
      image.data.set([r * 255, g * 255, b * 255, 255], 4 * (width * y + x));
    }
  context.putImageData(image, 0, 0);
  return (index: number) => {
    const x = x0 + (index % side) * scale;
    const y = y0 + Math.floor(index / side) * scale;
    return Array.from(context.getImageData(x, y, 1, 1).data);
  };
}

export function checkProof(font: TerminalFont, { left, right }: Projections) {
  const source = Symbol("type slug");
  function fit(previous: Refitted<PlacedCluster>, text: string) {
    const layout = fitCells(
      text,
      [{ start: 0, end: 1, action: undefined }],
      {
        columns: 1,
        width: side,
        height: side,
        baseline: 24,
        cells: () => 1,
      },
      font,
    );
    const request = beginRefit(previous);
    const next = finishRefit(
      request,
      request.request,
      [
        {
          source,
          destination: { x: 0, y: 0 },
          ink: layout.clusters[0]!,
        },
      ],
      (ink) => ink,
    );
    if (next.kind !== "fitted") throw Error("lost a fit");
    return next.fit;
  }
  const original = fit(emptyFit(), "O");
  const held = original.placements[0]!;
  const pixels = raster(held.ink);
  const bounds = held.ink.bounds!;
  const counter =
    Math.floor(bounds.x + bounds.width / 2) +
    side * Math.floor(bounds.y + bounds.height / 2);
  const full = pixels.indexOf(255);
  const edge = pixels.findIndex((alpha) => alpha > 48 && alpha < 208);
  if (full < 0 || edge < 0 || pixels[counter] !== 0)
    throw Error("expected a covered stroke, edge and counter");

  const a = surface(),
    b = surface();
  const covers = (ctx: CanvasRenderingContext2D, view: PrintProjection) =>
    paint(ctx, held.ink, view)(full);
  const windows = [
    left.map((view) => covers(a, view)),
    right.map((view) => covers(b, view)),
  ];
  const edges = [black, white].map((ground) => {
    const read = paint(a, held.ink, left[1]!, ground, 0.5);
    return { edge: read(edge), counter: read(counter) };
  });

  const live = fit(original, "X").placements[0]!;
  if (live.identity !== held.identity)
    throw Error("lost the surviving placement");
  const changed = raster(live.ink).findIndex(
    (alpha, i) => alpha === 255 && pixels[i] === 0,
  );
  if (changed < 0) throw Error("missing new ink");
  const replacement = paint(a, live.ink, left[4]!)(changed);
  const proof = paint(b, held.ink, right[1]!)(changed);
  return { windows, edges, coverage: pixels[edge], replacement, proof };
}
