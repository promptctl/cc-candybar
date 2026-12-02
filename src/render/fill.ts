// A row's cells fitted to the width it is drawn at: the leftover given to the
// segments that asked for it (brandon-layout-0c2), and a cell wider than a line
// divided across lines.
//
// `width: "fill"` cannot be resolved where it is authored: a segment knows its own
// content and nothing about its siblings, and the leftover is a fact about the ROW.
// So the segment states a demand on its cell (`LaidCell.fill`,
// template-engine/layout.ts) and this module resolves every demand in one place,
// immediately before the row is drawn — the one seam where the cells and the
// width are both in hand [LAW:single-enforcer].
//
// A row breaks only between strip items, and FlexStrip draws an item as one
// block, so a cell wider than a line has to reach it as several items. Claude
// Code draws each line of the bar truncated, so a line left over-wide loses its
// right end where the bar cannot see it.

import { asCellCol, cellFit, cellLen, type RichText } from "@promptctl/rich-js";

import {
  sizeCell,
  stripItem,
  type CellSizing,
  type LaidCell,
} from "../template-engine/layout.js";
import {
  drawStripCells,
  lineWidth,
  stripChromeCols,
  stripSeamCols,
  WIDEST_GLYPH_COLS,
  type BuildLineOptions,
} from "./strip.js";
import { plainOf } from "./frame.js";
import type { RowItem } from "./effect.js";

// The cells an item joining `before` finds taken on its line. Measured through
// the draw that will write them, as a fill's leftover is. An unpainted line draws
// no caps to take back, so this reads two short of it, and a piece that doesn't
// fit there takes the next line as any strip item does.
function takenOnLine(
  before: readonly RowItem[],
  options: BuildLineOptions,
): number {
  if (before.length === 0) return 0;
  const { lines } = drawStripCells(
    before.map(({ owner }) => owner),
    options,
  );
  const last = cellLen(plainOf(lines[lines.length - 1]!));
  return Math.max(0, last - stripChromeCols(options) + stripSeamCols(options));
}

// Whether a cell stands as it is. One that clears a line does, however it is
// painted. Past that, the caps are drawn only where the cell is painted, so what
// decides is the cell measured through the draw that will write it.
function fits(
  cell: RichText,
  line: number,
  options: BuildLineOptions,
): boolean {
  if (cell.cellLength <= line) return true;
  const { lines } = drawStripCells([cell], { ...options, width: Infinity });
  return cellLen(plainOf(lines.flat())) <= options.width;
}

// The prefix reserves the space taken on the open line. Only its length is
// removed: the remaining pieces are rich-js's actual glyphs and spans, even
// when a soft hyphen becomes visible or hanging whitespace is cropped.
function dividedToLine(
  item: RowItem,
  line: number,
  before: readonly RowItem[],
  options: BuildLineOptions,
): readonly RowItem[] {
  if (fits(item.owner, line, options)) return [item];
  const text = item.owner.copy().expandTabs();
  const indent =
    text.plain.trim() === "" ? 0 : Math.min(takenOnLine(before, options), line);
  if (indent > 0) text.padLeft(1).padLeft(indent - 1, "x");
  text.noWrap = false;
  text.overflow = "fold";
  const pieces = text.wrap({ maxWidth: line });
  return pieces.flatMap((wrapped, i) => {
    const piece = i === 0 && indent > 0 ? wrapped.slice(indent) : wrapped;
    if (pieces.length > 1 && piece.plain.trim() === "") return [];
    return [{ ...item, owner: piece.padLeft(i > 0 ? options.padding : 0) }];
  });
}

// A pending value wears its current controls. Anchor the trail at the right
// edge: a wide control that straddles a piece boundary moves left whole, with
// the space on its left. Fill from the other edge with the lead and marker.
function placeholderPieces(
  cell: LaidCell,
  widths: readonly number[],
): RowItem[] | undefined {
  const { text, placement, lead } = cell;
  let trail = cell.trail?.copy().expandTabs();
  const tails = widths.map(() => text.blankCopy());
  for (let i = widths.length - 1; i >= 0 && trail?.plain; --i) {
    const tail = trail
      .copy()
      .truncate(widths[i]!, { mode: "left", marker: "" });
    tails[i] = tail;
    trail = trail.slice(0, trail.plain.length - tail.plain.length);
  }
  const head = stripItem({ text, placement, lead }).copy().expandTabs();
  let at = 0;
  const pieces = widths.map((width, i) => {
    const tail = tails[i]!;
    const room = width - tail.cellLength;
    const end = at + cellFit(head.plain.slice(at), asCellCol(room)).length;
    const owner = text.blankCopy().append(head.slice(at, end));
    owner.padRight(room - owner.cellLength).append(tail);
    at = end;
    return { owner, placement };
  });
  // The current controls can grow after a state write. If they no longer
  // fit the previous footprint, lay them out at their new natural width.
  return !trail?.plain && at === head.plain.length ? pieces : undefined;
}

/**
 * Fit one row to the width it is drawn at, returning the strip items it draws,
 * each beside the effect its cell demands. Fill settles first, because a fill
 * grows only a row that fits; then any item still wider than a line is divided.
 *
 * [LAW:dataflow-not-control-flow] A line is the width less the strip's caps and
 * a piece's padding, floored at the widest glyph: below that nothing fits and the
 * fold has to stay finite. `autoWrap` off or an unbounded width make it Infinity,
 * a value under which no item divides.
 *
 * `stripChromeCols` is a painted cell's caps, the most a cell costs, so a piece
 * fits however it is painted. An unpainted cell that does divide wraps two
 * columns early and its pieces can share a line with no seam between them, so
 * a piece cropped of its word gap can touch the next.
 */
export function fitRow(
  row: readonly LaidCell[],
  options: BuildLineOptions,
  wrapped?: Map<LaidCell, readonly number[]>,
): readonly RowItem[] {
  const line = Math.max(
    WIDEST_GLYPH_COLS,
    lineWidth(options) - stripChromeCols(options) - options.padding,
  );
  const fitted: RowItem[] = [];
  filled(row, options).forEach((item, i) => {
    const cell = row[i]!;
    const held =
      cell.pendingWidths && placeholderPieces(cell, cell.pendingWidths);
    const pieces = held ?? dividedToLine(item, line, fitted, options);
    if (pieces.length > 1)
      wrapped?.set(
        cell,
        pieces.map(({ owner }) => owner.cellLength),
      );
    fitted.push(...pieces);
  });
  return fitted;
}

/**
 * Give every fill-demanding cell in one row its share of the leftover width, and
 * return the row as strip items, each beside the effect
 * its cell demands — the cell's other demand, settled where its row is drawn,
 * so it travels with the item it was laid as rather than by position.
 *
 * Leaves every cell content-sized when nothing demanded fill — the common path,
 * which pays one scan — and when the width is not finite, because "the rest of the row"
 * means nothing against an unbounded row (the measuring draw above runs at
 * Infinity, and a content-sized cell is the honest answer there).
 *
 * [LAW:no-ambient-temporal-coupling] The width the row already occupies is
 * MEASURED, not modelled: the row is drawn once as it stands, through the very
 * function that will draw it for real, and each fill grows by its share of the
 * difference. A model of the joiner chrome would be a second theory of the strip's
 * geometry — and the numbers differ per endcaps shape (caps per row for powerline and
 * capsule, a cost per seam for every shape) and for `plain` depend on the author's
 * own separator text, so the theory would have to track user data to stay true.
 */
function filled(
  row: readonly LaidCell[],
  options: BuildLineOptions,
): readonly RowItem[] {
  // The row's items as its cells stand: once sized, every fill's lead and trail
  // rejoin it here.
  const items = (): RowItem[] =>
    row.map((cell) => ({ owner: stripItem(cell), placement: cell.placement }));
  const demands: Array<{ at: number; how: CellSizing }> = [];
  row.forEach(({ fill }, at) => {
    if (fill !== undefined) demands.push({ at, how: fill });
  });
  if (demands.length === 0) return items();
  if (!Number.isFinite(options.width)) return items();

  // The row AS IT STANDS, through the very function that will draw it for
  // real. No stand-in cell and no chrome model: whatever the joiner costs — caps
  // and seams for powerline and capsule, the author's own separator text for
  // plain — it is already in this number.
  //
  // An emptied stand-in was the first attempt and was wrong in a way only
  // measurement would have caught: FlexStrip FOLDS THE LINE at a zero-width cell,
  // so the probe row wrapped and reported the width of its first fragment (4
  // columns instead of 9), and every fill came out five columns too wide.
  const natural = drawStripCells(row.map(stripItem), options).lines;
  // Already wrapping at its natural width: the row has no leftover to give, and
  // line 0 would under-report it anyway. The clamp case, reached honestly.
  if (natural.length > 1) return items();

  // `cellLen` is the measure the strip wraps by, so this is the row's own
  // arithmetic rather than a second opinion about character widths.
  const deficit = Math.max(0, options.width - cellLen(plainOf(natural.flat())));
  // Even shares of the deficit, remainder to the last demand so the row lands on
  // the width exactly rather than one column short per fill. Each fill GROWS from
  // its natural width, because that width is already inside the measurement above.
  const share = Math.floor(deficit / demands.length);
  const remainder = deficit - share * demands.length;
  // The content grows, then its lead and trail rejoin: a left-justified fill
  // pads BEFORE the trail, never after it.
  demands.forEach(({ at, how }, i) => {
    const grow = share + (i === demands.length - 1 ? remainder : 0);
    const { text } = row[at]!;
    sizeCell(text, text.cellLength + grow, how);
  });
  return items();
}
