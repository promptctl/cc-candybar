import { cellSourcesAt, fitCells } from "@promptctl/candymotion";
import { checkProof, type Projections } from "./proof-browser.js";
import { latinFace, rasterFont, wideFace } from "./raster-font.js";

export async function checkTerminalFont(
  url: string,
  fallbackUrl: string,
  projections: Projections,
) {
  const { document, FontFace } = globalThis;
  const face = new FontFace(latinFace, `url(${url})`);
  const fallback = new FontFace(wideFace, `url(${fallbackUrl})`);
  await Promise.all([face.load(), fallback.load()]);
  document.fonts.add(face);
  document.fonts.add(fallback);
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
  const typeface = rasterFont(28);
  let fits = 0;
  const print = checkProof(
    {
      shape(...args) {
        fits++;
        return typeface.shape(...args);
      },
    },
    projections,
  );
  if (fits !== 2) throw Error("repaint requested a new fit");
  if (!document.fonts.delete(face) || !document.fonts.delete(fallback))
    throw Error("font retirement");
  const [blank, accent, a, b, wide] = layout.clusters;
  if (
    blank?.bounds ||
    !accent?.bounds ||
    !a?.bounds ||
    !b?.bounds ||
    a.action === b.action ||
    accent.font !== layout.requestedFont ||
    accent.start !== 1 ||
    accent.end !== 3 ||
    wide?.font !== wideFace ||
    wide.columns !== 2 ||
    wide.column !== 4 ||
    !wide.bounds ||
    !(layout.ascent > 0) ||
    !(accent.advance > 0)
  )
    throw Error("font layout");
  // [LAW:behavior-not-structure] After retirement, find the crossbar of 界,
  // the gap below it and the right leg in the retained ink.
  const bar = cellSourcesAt(layout, 38.5, 4.5)[0];
  if (
    !bar ||
    bar.action !== actions[3] ||
    bar.start !== 5 ||
    bar.end !== 6 ||
    cellSourcesAt(layout, 38.5, 11.5).length ||
    cellSourcesAt(layout, 40.5, 11.5)[0]?.action !== actions[3]
  )
    throw Error("missing retained 界 ink or source");
  return {
    print,
    font: layout.requestedFont,
    fallback: wide.font,
    wide: {
      advance: wide.advance,
      baseline: wide.baseline,
      bounds: wide.bounds,
    },
    ascent: layout.ascent,
    advance: accent.advance,
    bounds: accent.bounds,
    columns: layout.clusters.map((c) => c.column),
  };
}
