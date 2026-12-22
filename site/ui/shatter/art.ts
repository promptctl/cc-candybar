import { artwork, labels, letters, rowHeight } from "./fit";
import { inkProgress, type Layer } from "./sequence";

const font = '18px Powerline, Menlo, Consolas, "Liberation Mono", monospace';
const density = 2;
function canvas(width: number, height: number) {
  const sheet = document.createElement("canvas");
  sheet.width = density * width;
  sheet.height = density * height;
  const ctx = sheet.getContext("2d")!;
  ctx.scale(density, density);
  ctx.font = font;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  return ctx;
}

// Measure the fitted Powerline glyph once. Read the outer edge at each
// material row. Adjacent silhouettes then share the exact same boundary.
export async function grid() {
  const arrow = "\uE0B0";
  if (!(await document.fonts.load("18px Powerline", arrow)).length)
    throw Error("The Powerline font is unavailable");
  const cell = Math.round(canvas(1, 1).measureText("0000000000").width / 10);
  const ctx = canvas(cell, rowHeight);
  const m = ctx.measureText(arrow);
  ctx.scale(cell / (m.actualBoundingBoxLeft + m.actualBoundingBoxRight),
    rowHeight / (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent));
  ctx.fillText(arrow, m.actualBoundingBoxLeft, m.actualBoundingBoxAscent);
  const mask = ctx.getImageData(0, 0, cell * density, rowHeight * density);
  const tip = Array.from({ length: rowHeight }, (_, y) => {
    let i = mask.width;
    while (i && mask.data[4 * ((y * density + 1) * mask.width + i) - 1]! < 128) i--;
    return i / density;
  });
  return { cell, tip };
}

export type Grid = Awaited<ReturnType<typeof grid>>;

export function surface(healthy: boolean, compact: boolean, grid: Grid, tokens: number, seed: number) {
  const art = artwork(healthy, tokens, compact, grid.cell, grid.tip, seed);
  const base = canvas(art.width, art.height);
  for (const [i, site] of art.sites.entries()) {
    const box = art.bounds[i]!;
    const paper = art.sections[i]!.glyphs.find((g) => g.part?.kind === "body")?.paper;
    if (!paper) throw Error("A Powerline body must have a background");
    base.fillStyle = paper;
    for (const row of site.rows) base.fillRect(row.x - box.x, row.y - box.y + i * rowHeight, row.w, row.h);
  }
  const { bounds, width, height, extent, meter, button, sites } = art;
  function inscription(value: number) {
    const updated = value === tokens ? art.sections : labels(healthy, value, compact, grid.cell);
    if (updated.length !== bounds.length || updated.some((section, i) =>
      section.boxes[0]!.x !== bounds[i]!.x || section.boxes[0]!.w !== bounds[i]!.w))
      throw Error("The reading changed the service layout");
    return updated.map((s) => letters(s, seed));
  }
  return { sites, bounds, width, height, extent, meter, button, paper: base.canvas, inscription, reading: tokens };
}

export type Surface = ReturnType<typeof surface>;

// [LAW:locality-or-seam] One inscription per occurrence. An outgoing
// impression can coexist with a new live reading of the very same item.
export function inkSheet(layer: Layer<Surface>) {
  const art = layer.item;
  const ink = canvas(art.width, art.height);
  const previous: string[] = [];
  let cached: { reading: number; labels: ReturnType<Surface["inscription"]> } | undefined;
  function paint(time: number, reading: number) {
    if (cached?.reading !== reading) cached = { reading, labels: art.inscription(reading) };
    let dirty = false;
    for (const [index, label] of cached.labels.entries()) {
      const progress = inkProgress(layer, layer.supports[index]!, time);
      const text = progress !== undefined ? label.at(progress) : label.glyphs.map((g) => g.text);
      const value = text.join("");
      if (previous[index] === value) continue;
      previous[index] = value;
      dirty = true;
      const top = index * rowHeight;
      ink.clearRect(0, top, art.width, rowHeight);
      for (const [i, g] of label.glyphs.entries()) {
        const { x, w, h } = g.box;
        ink.fillStyle = g.foreground;
        ink.fillText(text[i]!, x - art.bounds[index]!.x + w / 2, top + h / 2 + 1, w);
      }
    }
    return dirty;
  }
  return { paint, canvas: ink.canvas };
}
