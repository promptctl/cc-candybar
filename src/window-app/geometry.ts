import type { Glyph, Picture, Rect } from "../render/picture.js";

// [LAW:domain-language] An edge clips visible material, never the font's
// advance. The painter can still write two separate colours into a wide slot.
interface MeasuredGlyph extends Glyph {
  readonly advance: Pick<Rect, "x" | "w">;
}

// The box a picture is seen in. Glyphs are placed from its top left, and
// only what shows inside it is visible material.
export type Bounds = Pick<DOMRectReadOnly, "left" | "top" | "right" | "bottom">;

// The viewport as a box whose origin is the window's top left.
export const viewportOf = (win: Window): Bounds => ({
  left: 0,
  top: 0,
  right: win.innerWidth,
  bottom: win.innerHeight,
});

// [LAW:one-source-of-truth] Fitted runs can split inside a link or change
// colour without changing the text. Ranges follow WebKit's font advances
// across those boundaries, including fallback fonts for wide glyphs.
// The bar's own box bounds what is drawn in the bar, wherever the viewport
// has scrolled to. What is drawn over the terminal is bounded by the viewport.
export function measureBar(
  bar: HTMLElement,
  picture: Picture<"cells">,
  base: Bounds,
) {
  const doc = bar.ownerDocument;
  const range = doc.createRange();
  const lines = bar.querySelectorAll<HTMLElement>("[data-row]");
  // [LAW:parse-dont-validate] A stale DOM cannot supply this picture's
  // coordinates. The painter reports an unmeasured palette to its host.
  if (lines.length !== picture.lines.length) return;
  const rows: MeasuredGlyph[][] = [];
  for (const [y, glyphs] of picture.lines.entries()) {
    const line = lines[y]!;
    if (line.textContent !== glyphs.map((g) => g.text).join("")) return;
    const row = line.getBoundingClientRect();
    // [LAW:effects-at-boundaries] A range includes text hidden by overflow.
    // Preserve each slot, but only the visible part can block an arrival.
    const left = Math.max(row.left, base.left);
    const right = Math.min(row.right, base.right);
    const top = Math.max(row.top, base.top);
    const height = Math.max(0, Math.min(row.bottom, base.bottom) - top);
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
    const measured: MeasuredGlyph[] = [];
    // The walker advances in text order, including across styled spans.
    for (const glyph of glyphs) {
      range.setStart(...boundary(glyph.offset));
      // The final code unit belongs to this glyph even at a span boundary.
      const [last, index] = boundary(glyph.offset + glyph.text.length - 1);
      range.setEnd(last, index + 1);
      const box = range.getBoundingClientRect();
      const x = Math.min(right, Math.max(left, box.left));
      measured.push({
        ...glyph,
        advance: { x: box.left - base.left, w: box.width },
        box: {
          x: x - base.left,
          y: top - base.top,
          w: Math.max(0, Math.min(right, box.right) - x),
          h: height,
        },
      });
    }
    rows.push(measured);
  }
  return { units: "pixels", lines: rows } as const;
}
