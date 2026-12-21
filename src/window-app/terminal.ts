import type { PanelHandoff } from "../bar-window/panel-protocol.js";
import { bodyOf, partKey, type Part } from "../render/part.js";
import {
  pictureOf,
  inPixels,
  type PanelRun,
  type PanelRow,
} from "../render/picture.js";
import { CLAUDE_STATUSLINE_INSET } from "../render/statusline-geometry.js";
import { palette } from "./impact.js";
import { styleOf } from "./rows.js";

export interface CellSize {
  width: number;
  height: number;
}

// [LAW:one-source-of-truth] The one rule that sizes a bar's type from the
// terminal's cell: a line is the cell's height, and the type is the cell's
// width over the font's advance ratio.
export function sizeBar(bar: HTMLElement, cell: CellSize): void {
  bar.style.lineHeight = cell.height + "px";
  bar.style.fontSize = cell.width / 0.60205 + "px";
}
type TerminalFrame = NonNullable<PanelHandoff["frame"]>;

// [LAW:parse-dont-validate] The panel wire carries run identities as text.
// Restore the same fitted occurrences that the native WebKit view uses.
function placement({ body, left, right }: PanelRun): Part | undefined {
  if (body !== undefined) return { kind: "body", key: body };
  if (left !== undefined) return { kind: "join", left, right };
  if (right !== undefined) return { kind: "join", right };
  return undefined;
}

// [LAW:one-source-of-truth] Use the terminal's integer cell intervals for
// type, material and input. A fallback font can advance by a different width.
export function terminalDrawing(
  bar: HTMLElement,
  frame: TerminalFrame,
  cell: CellSize,
) {
  const rows = frame.rows.map((row) => ({
    ...row,
    runs: row.runs.map((run) => ({ ...run, [partKey]: placement(run) })),
  }));
  // [LAW:one-source-of-truth] The terminal's cell is a row's height, whatever
  // the viewport holds of the rows.
  const drawing = terminalProjection(bar, rows, cell);
  function hit(x: number, y: number, live: ReadonlySet<string | null>) {
    const glyph = drawing.picture.lines[Math.floor(y / cell.height)]?.find(
      ({ box }) => box.x <= x && x < box.x + box.w,
    );
    if (glyph?.run.clickable && live.has(bodyOf(glyph.run) ?? null))
      return glyph.run.at;
    return undefined;
  }
  return { ...drawing, hit, revision: frame.revision, cell };
}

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
