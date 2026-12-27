import { pictureOf, inPixels, type PanelRow } from "../render/picture.js";
import { CLAUDE_STATUSLINE_INSET } from "../render/statusline-geometry.js";
import { palette } from "./palette.js";
import { styleOf } from "./rows.js";

import type { CellSize } from "./cell.js";
export { sizeBar, type CellSize } from "./cell.js";
export function terminalProjection(
  bar: HTMLElement,
  fitted: readonly PanelRow[],
  cell: CellSize,
) {
  const doc = bar.ownerDocument;
  const element = doc.createElement("div");
  const h = cell.height;
  const rows = fitted.map(({ runs }, row) => ({
    runs: runs.map((run, x) => ({ ...run, at: { row, run: x } })),
  }));
  // [LAW:one-source-of-truth] The picture is drawn in these colours, and the drawing
  // reports them, so a caller that compares colours compares what was drawn.
  const colours = palette(bar);
  const picture = inPixels(pictureOf(rows, colours), ({ row, from, to }) => ({
    x: (CLAUDE_STATUSLINE_INSET + from) * cell.width,
    y: row * h,
    w: (to - from) * cell.width,
    h,
  }));
  for (const line of picture.lines)
    for (const glyph of line) {
      const { text, box, run } = glyph;
      const span = doc.createElement("span");
      span.textContent = text;
      if (/^\p{Extended_Pictographic}$/u.test(text)) {
        span.style.fontFamily = '"Apple Color Emoji"';
        span.style.fontSize = "min(1em," + box.w + "px)";
      }
      span.className = run.attrs.join(" ");
      Object.assign(span.style, styleOf(run), {
        position: "absolute",
        left: box.x + "px",
        top: box.y + "px",
        width: box.w + "px",
        height: box.h + "px",
        lineHeight: box.h + "px",
        color: glyph.foreground,
        backgroundColor: glyph.paper ?? "transparent",
      });
      element.append(span);
    }
  return { element, picture, colours };
}
