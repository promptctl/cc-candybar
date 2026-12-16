import {
  inPixels,
  type Glyph,
  type Picture,
  type Rect,
} from "../render/picture.js";

// [LAW:one-source-of-truth] Fitted runs can split inside a link or change
// colour without changing the text. Ranges follow WebKit's font advances
// across those boundaries, including fallback fonts for wide glyphs.
export function measureBar(
  bar: HTMLElement,
  picture: Picture,
): Picture | undefined {
  const doc = bar.ownerDocument;
  const base = bar.getBoundingClientRect();
  const range = doc.createRange();
  const lines = bar.querySelectorAll<HTMLElement>("[data-row]");
  // [LAW:parse-dont-validate] A stale DOM cannot supply this picture's
  // coordinates. The painter reports an unmeasured palette to its host.
  if (lines.length !== picture.lines.length) return;
  const rows: Array<(glyph: Glyph) => Rect> = [];
  for (const [y, glyphs] of picture.lines.entries()) {
    const line = lines[y]!;
    if (line.textContent !== glyphs.map((g) => g.text).join("")) return;
    const row = line.getBoundingClientRect();
    const walker = doc.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text | null;
    let start = 0;
    function boundary(at: number): [Text, number] {
      while (node && start + node.length <= at) {
        start += node.length;
        node = walker.nextNode() as Text | null;
      }
      if (!node)
        throw new Error("The displayed bar ended before its fitted glyphs");
      return [node, at - start];
    }
    rows.push((glyph: Glyph) => {
      range.setStart(...boundary(glyph.offset));
      // The final code unit belongs to this glyph even at a span boundary.
      const [last, index] = boundary(glyph.offset + glyph.text.length - 1);
      range.setEnd(last, index + 1);
      const box = range.getBoundingClientRect();
      return {
        x: box.left - base.left,
        y: row.top - base.top,
        w: box.width,
        h: row.height,
      };
    });
  }
  return inPixels(picture, (glyph) => rows[glyph.row]!(glyph));
}
