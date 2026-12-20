import type { Glyph, Picture, Rect } from "../render/picture.js";

// [LAW:domain-language] An edge clips visible material, never the font's
// advance. The painter can still write two separate colours into a wide slot.
interface MeasuredGlyph extends Glyph {
  readonly advance: Pick<Rect, "x" | "w">;
}

interface MeasuredPicture {
  readonly units: "pixels";
  readonly lines: MeasuredGlyph[][];
}

// [LAW:no-silent-failure] Why a bar's DOM could not supply its picture's
// coordinates, so the painter's host can say which row disagreed.
export interface Unmeasured {
  readonly unmeasured: string;
}

// [LAW:one-source-of-truth] Fitted runs can split inside a link or change
// colour without changing the text. Ranges follow WebKit's font advances
// across those boundaries, including fallback fonts for wide glyphs.
export function measureBar(
  bar: HTMLElement,
  picture: Picture<"cells">,
): MeasuredPicture | Unmeasured {
  const doc = bar.ownerDocument;
  const base = bar.getBoundingClientRect();
  const range = doc.createRange();
  const lines = bar.querySelectorAll<HTMLElement>("[data-row]");
  // [LAW:parse-dont-validate] A stale DOM cannot supply this picture's
  // coordinates. The painter reports an unmeasured palette to its host.
  if (lines.length !== picture.lines.length)
    return {
      unmeasured: `the DOM has ${lines.length} rows, the picture ${picture.lines.length}`,
    };
  const rows: MeasuredGlyph[][] = [];
  for (const [y, glyphs] of picture.lines.entries()) {
    const line = lines[y]!;
    if (line.textContent !== glyphs.map((g) => g.text).join(""))
      return { unmeasured: `row ${y}'s DOM text differs from its picture` };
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
    function boundary(at: number): readonly [Text, number] | null {
      while (node && start + node.length <= at) {
        start += node.length;
        node = walker.nextNode() as Text | null;
      }
      return node && ([node, at - start] as const);
    }
    const measured: MeasuredGlyph[] = [];
    // The walker advances in text order, including across styled spans.
    for (const glyph of glyphs) {
      const first = boundary(glyph.offset);
      // The final code unit belongs to this glyph even at a span boundary.
      const last = boundary(glyph.offset + glyph.text.length - 1);
      if (!first || !last)
        return {
          unmeasured: `row ${y}'s DOM ends before column ${glyph.from}`,
        };
      range.setStart(...first);
      range.setEnd(last[0], last[1] + 1);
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
  return { units: "pixels", lines: rows };
}
