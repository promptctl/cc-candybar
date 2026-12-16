import type { Glyph, Picture } from "../render/picture.js";
import type { Rect } from "./tool-trace.js";

export interface MeasuredBar {
  readonly picture: Picture;
  readonly bounds: ReadonlyMap<Glyph, Rect>;
}

// [LAW:one-source-of-truth] A sample can split and merge colour runs. Walk
// the committed text in order, across links and painter slots alike. Ranges
// follow the actual font advances, including fallback fonts for wide glyphs.
export function measureBar(bar: HTMLElement, picture: Picture): MeasuredBar {
  const doc = bar.ownerDocument;
  const base = bar.getBoundingClientRect();
  const bounds = new Map<Glyph, Rect>();
  const range = doc.createRange();
  const lines = bar.querySelectorAll<HTMLElement>("[data-row], .line");
  // [LAW:parse-dont-validate] The DOM is an independent presentation
  // boundary. Reject a stale fit before associating ranges with its keys.
  if (lines.length !== picture.lines.length)
    throw new Error("Displayed and fitted bar heights differ");
  for (const [y, glyphs] of picture.lines.entries()) {
    const line = lines[y]!;
    if (line.textContent !== glyphs.map((g) => g.text).join(""))
      throw new Error(`Displayed row ${y} differs from its fitted text`);
    const row = line.getBoundingClientRect();
    const walker = doc.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode() as Text | null;
    let start = 0;
    function boundary(at: number): [Text, number] {
      while (node && start + node.length < at) {
        start += node.length;
        node = walker.nextNode() as Text | null;
      }
      if (!node)
        throw new Error("The displayed bar ended before its fitted glyphs");
      return [node, at - start];
    }
    for (const glyph of glyphs) {
      range.setStart(...boundary(glyph.offset));
      range.setEnd(...boundary(glyph.offset + glyph.text.length));
      const box = range.getBoundingClientRect();
      bounds.set(glyph, {
        x: box.left - base.left,
        y: row.top - base.top,
        w: box.width,
        h: row.height,
      });
    }
  }
  return { picture, bounds };
}
