import { fitCells } from "@promptctl/candymotion";
import { checkProof, type Projections } from "./proof-browser.js";
import { rasterFont } from "./raster-font.js";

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
