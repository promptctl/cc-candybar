import {
  fitCells,
  type FontPatch,
  type TerminalFont,
  type InkVertex,
} from "@promptctl/candymotion";
import { checkProof, type Projections } from "./proof-browser.js";

// [LAW:one-way-deps] Canvas supplies font measurements and raster ink to the
// headless layout. The layout owns cell allocation and source correspondence.
function rasterFont(size: number): TerminalFont {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 48;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("canvas unavailable");
  const font: TerminalFont = {
    shape(_text, clusters) {
      const shaped = clusters.map(({ start, end, text }) => {
        // The bundled Latin face has no CJK glyph. Record the selected fallback.
        const family = text === "界" ? "sans-serif" : '"Signal Space"';
        ctx.font = `${size}px ${family}`;
        ctx.textBaseline = "alphabetic";
        const metric = ctx.measureText(text);
        ctx.clearRect(0, 0, 64, 48);
        ctx.fillText(text, 8, 24);
        const pixels = ctx.getImageData(0, 0, 64, 48).data;
        const patches: FontPatch[] = [];
        const point = (x: number, y: number): InkVertex => ({
          x: x - 8,
          y: y - 24,
          u: x - 8,
          v: y - 24,
        });
        for (let y = 0; y < 48; y++)
          for (let x = 0; x < 64; x++) {
            const alpha = pixels[(y * 64 + x) * 4 + 3]!;
            if (!alpha) continue;
            const a = point(x, y),
              b = point(x + 1, y),
              c = point(x + 1, y + 1),
              d = point(x, y + 1);
            const artwork = `coverage:${alpha}`;
            patches.push(
              { artwork, vertices: [a, b, c] },
              { artwork, vertices: [a, c, d] },
            );
          }
        return { start, end, font: family, advance: metric.width, patches };
      });
      ctx.font = `${size}px "Signal Space"`;
      const metrics = ctx.measureText("Mg");
      return {
        requestedFont: "Signal Space",
        ascent: metrics.fontBoundingBoxAscent,
        descent: metrics.fontBoundingBoxDescent,
        clusters: shaped,
      };
    },
  };
  return font;
}

export async function checkTerminalFont(url: string, projections: Projections) {
  const face = new FontFace("Signal Space", `url(${url})`);
  await face.load();
  document.fonts.add(face);
  const font = rasterFont(12);
  const text = " e\u0301AA界",
    actions = [Symbol("accent"), Symbol("A1"), Symbol("A2"), Symbol("wide")];
  const layout = fitCells(
    text,
    [
      { start: 0, end: 1, action: undefined },
      { start: 1, end: 3, action: actions[0] },
      { start: 3, end: 4, action: actions[1] },
      { start: 4, end: 5, action: actions[2] },
      { start: 5, end: 6, action: actions[3] },
    ],
    {
      columns: 6,
      width: 8,
      height: 16,
      baseline: 12,
      cells: (c) => (c.text === "界" ? 2 : 1),
    },
    font,
  );
  const print = checkProof(rasterFont(28), projections);
  document.fonts.delete(face);
  const [blank, accent, a, b, wide] = layout.clusters;
  if (
    blank?.bounds ||
    !accent?.bounds ||
    !a?.bounds ||
    !b?.bounds ||
    a.action === b.action ||
    wide?.font !== "sans-serif" ||
    wide.column !== 4 ||
    !wide.bounds ||
    !(layout.ascent > 0) ||
    !(accent.advance > 0)
  )
    throw Error("font layout");
  return {
    print,
    font: layout.requestedFont,
    fallback: wide.font,
    ascent: layout.ascent,
    advance: accent.advance,
    bounds: accent.bounds,
    columns: layout.clusters.map((c) => c.column),
  };
}
