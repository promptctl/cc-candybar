import type { PanelHandoff } from "../bar-window/panel-protocol.js";
import { partKey, type Part } from "../render/part.js";
import { pictureOf, inPixels, type PanelRun } from "../render/picture.js";
import { CLAUDE_STATUSLINE_INSET } from "../render/statusline-geometry.js";
import { palette } from "./impact.js";
import { styleOf } from "./rows.js";

export interface CellSize {
  width: number;
  height: number;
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
  const doc = bar.ownerDocument;
  const element = doc.createElement("div");
  const h = Math.min(cell.height, bar.clientHeight / frame.rows.length);
  const rows = frame.rows.map(({ runs }, row) => ({
    runs: runs.map((run, x) => ({
      ...run,
      [partKey]: placement(run),
      at: { row, run: x },
    })),
  }));
  const picture = inPixels(
    pictureOf(rows, palette(bar)),
    ({ row, from, to }) => ({
      x: (CLAUDE_STATUSLINE_INSET + from) * cell.width,
      y: row * h,
      w: (to - from) * cell.width,
      h,
    }),
  );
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
  function hit(x: number, y: number, live: ReadonlySet<string | null>) {
    const glyph = picture.lines[Math.floor(y / h)]?.find(
      ({ box }) => box.x <= x && x < box.x + box.w,
    );
    if (glyph?.run.clickable && live.has(glyph.run.body ?? null))
      return glyph.run.at;
    return undefined;
  }
  return { element, picture, hit, revision: frame.revision };
}
