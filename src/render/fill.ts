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

import {
  asCellCol,
  cellFit,
  cellLen,
  RichText,
  Style,
  type TextStyle,
} from "@promptctl/rich-js";

import {
  sizeCell,
  stripItem,
  type CellSizing,
  type LaidCell,
} from "../template-engine/layout.js";
import {
  drawPlacedCells,
  preparePlacedStrip,
  lineWidth,
  capBudget,
  maxCapBudget,
  joinAdjustment,
  WIDEST_GLYPH_COLS,
  type BuildLineOptions,
  type Placed,
} from "./strip.js";
import { linkFromStyle } from "./link-style.js";
import { isErrorRed } from "./segment-color.js";
import { plainOf } from "./frame.js";
import { ROW_MARK, blank } from "./row-marks.js";
import { type CellPlacement, type RowItem } from "./effect.js";
import type { PlacementEndcaps } from "../themes/policy.js";

// The cells `item` joining `before` finds taken on its line. Measured through
// the draw that will write them, as a fill's leftover is, and the seam it joins
// at between the two actual owners.
function takenOnLine(
  before: readonly RowItem[],
  item: RowItem,
  options: BuildLineOptions,
): number {
  const left = before.at(-1);
  if (left === undefined) return 0;
  const { lines } = drawPlacedCells(before, options);
  const last = cellLen(plainOf(lines[lines.length - 1]!));
  return Math.max(0, last + joinAdjustment(left, item, options));
}

// Whether a cell stands as it is. One that clears a line does, however it is
// painted. Past that, the caps are drawn only where the cell is painted, so what
// decides is the cell measured through the draw that will write it.
function fits(item: RowItem, line: number, options: BuildLineOptions): boolean {
  const cell = item.owner;
  if (cell.cellLength <= line) return true;
  const { lines } = drawPlacedCells([item], {
    ...options,
    width: Infinity,
  });
  return cellLen(plainOf(lines.flat())) <= options.width;
}

// The prefix reserves the space taken on the open line. Only its length is
// removed: the remaining pieces are rich-js's actual glyphs and spans, even
// when a soft hyphen becomes visible or hanging whitespace is cropped.
function dividedToLine(
  item: RowItem,
  before: readonly RowItem[],
  options: BuildLineOptions,
): readonly RowItem[] {
  const available = lineWidth(options) - options.padding;
  const maxCaps = maxCapBudget(item.placement, options);
  if (fits(item, available - maxCaps, options)) return [item];
  const text = item.owner.expandTabs();
  const taken = blank(text.plain) ? 0 : takenOnLine(before, item, options);
  const fold = (line: number) => {
    const indent = Math.min(taken, line);
    const divided = (
      indent > 0 ? text.padLeft(1).padLeft(indent - 1, "x") : text
    ).withFormat({ noWrap: false, overflow: "fold" });
    const pieces = divided.wrap({ maxWidth: line });
    return pieces.flatMap((wrapped, i) => {
      const piece = i === 0 && indent > 0 ? wrapped.slice(indent) : wrapped;
      if (pieces.length > 1 && blank(piece.plain)) return [];
      return [
        {
          ...item,
          owner: piece.padLeft(i > 0 ? options.padding : 0, ROW_MARK),
        },
      ];
    });
  };

  // A break can expose a painted span inside an otherwise unpainted cell.
  // Refold only if those exposed caps actually push a piece outside the row.
  const minimum = Math.max(WIDEST_GLYPH_COLS, available - maxCaps);
  let line = Math.max(minimum, available - capBudget(item, options));
  let pieces = fold(line);
  while (line > minimum) {
    const excess = pieces.reduce((max, piece) => {
      const room = options.width - piece.owner.cellLength;
      return room >= maxCaps
        ? max
        : Math.max(max, capBudget(piece, options) - room);
    }, 0);
    if (excess === 0) break;
    line = Math.max(minimum, line - excess);
    pieces = fold(line);
  }
  return pieces;
}

// A pending value wears its current controls. Anchor the trail at the right
// edge: a wide control that straddles a piece boundary moves left whole, with
// the space on its left. Fill from the other edge with the lead and marker.
function placeholderPieces(
  cell: LaidCell,
  widths: readonly number[],
): RowItem[] | undefined {
  const { text, placement, lead } = cell;
  let trail = cell.trail?.expandTabs();
  const tails = widths.map(() => text.blankCopy());
  for (let i = widths.length - 1; i >= 0 && trail?.plain; --i) {
    const tail = trail.truncate(widths[i]!, { mode: "left", marker: "" });
    tails[i] = tail;
    trail = trail.slice(0, trail.plain.length - tail.plain.length);
  }
  const head = stripItem({ text, placement, lead }).expandTabs();
  let at = 0;
  const pieces = widths.map((width, i) => {
    const tail = tails[i]!;
    const room = width - tail.cellLength;
    const end = at + cellFit(head.plain.slice(at), asCellCol(room)).length;
    let owner = text.blankCopy().append(head.slice(at, end));
    owner = owner.padRight(room - owner.cellLength).append(tail);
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
 * Each piece reserves its own painted endcaps, including on continuation lines.
 */
export function fitRow(
  row: readonly LaidCell[],
  options: BuildLineOptions,
  wrapped?: Map<LaidCell, readonly number[]>,
  sizes?: Map<LaidCell, RichText>,
  origins?: number[],
): ReadonlyArray<Placed<CellPlacement>> {
  const fitted: Array<Placed<CellPlacement>> = [];
  filled(row, options, sizes).forEach((item, i) => {
    const cell = row[i]!;
    const held =
      cell.pendingWidths && placeholderPieces(cell, cell.pendingWidths);
    const pieces = held ?? dividedToLine(item, fitted, options);
    if (pieces.length > 1)
      wrapped?.set(
        cell,
        pieces.map(({ owner }) => owner.cellLength),
      );
    pieces.forEach((piece, index) => {
      fitted.push(index === 0 ? piece : { ...piece, breakBefore: true });
      origins?.push(i);
    });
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
  sizes?: Map<LaidCell, RichText>,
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
  const natural = drawPlacedCells(items(), options).lines;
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
  const sized = [...row];
  demands.forEach(({ at, how }, i) => {
    const grow = share + (i === demands.length - 1 ? remainder : 0);
    const { text } = row[at]!;
    if (grow === 0) return;
    const value = sizeCell(text, text.cellLength + grow, how);
    sized[at] = { ...row[at]!, text: value };
    sizes?.set(row[at]!, value);
  });
  return sized.map((cell) => ({
    owner: stripItem(cell),
    placement: cell.placement,
  }));
}

// The last accepted frame owns a single fitted strip per visible row. Reuse its
// owners for effect masks as well: the strip stamps each run with that identity.
export interface FittedRow {
  readonly cells: readonly LaidCell[];
  readonly owners: readonly RichText[];
  readonly origins: readonly number[];
  readonly sized: ReadonlyMap<LaidCell, RichText>;
  readonly wrapped: ReadonlyMap<LaidCell, readonly number[]>;
  readonly layoutOptions: Pick<
    BuildLineOptions,
    | "width"
    | "wrap"
    | "padding"
    | "endcaps"
    | "separator"
    | "colorCompatibility"
  >;
  readonly strip: ReturnType<typeof preparePlacedStrip>;
}

// [LAW:one-source-of-truth] A prepared strip represents this exact geometry and
// draw depth; if any input changes, reuse would show the previous layout.
function sameLayoutOptions(
  a: FittedRow["layoutOptions"],
  b: BuildLineOptions,
): boolean {
  return (
    a.width === b.width &&
    a.wrap === b.wrap &&
    a.padding === b.padding &&
    a.endcaps === b.endcaps &&
    a.separator === b.separator &&
    a.colorCompatibility === b.colorCompatibility
  );
}

// [LAW:one-source-of-truth] The prepared strip captures only the shapes
// of the joins. Each draw pairs its fitted owners with the current cells
// through origins, including their identities, effects and readings.
function sameEnds(a: PlacementEndcaps, b: PlacementEndcaps): boolean {
  return (
    a.leftEndcap === b.leftEndcap &&
    a.rightEndcap === b.rightEndcap &&
    a.seam === b.seam
  );
}

function sameStyle(a: TextStyle, b: TextStyle): boolean {
  if (a === b) return true;
  if (typeof a === "string" || typeof b === "string") return false;
  if (!(a instanceof Style) || !(b instanceof Style))
    return (
      !(a instanceof Style) &&
      !(b instanceof Style) &&
      a.under === b.under &&
      sameStyle(a.over, b.over)
    );
  // A link marker encodes its target. Only a marker with a matching proof
  // can become an action; an authored string with the same bytes cannot.
  // [LAW:one-source-of-truth] rich-js style equality omits metadata. Preserve
  // the text's color intent and the proof of any linked action on reuse.
  return (
    a.equals(b) &&
    isErrorRed(a) === isErrorRed(b) &&
    (a.meta === b.meta ||
      (typeof linkFromStyle(a) === "object" &&
        typeof linkFromStyle(b) === "object"))
  );
}

function sameText(a: RichText | undefined, b: RichText | undefined): boolean {
  if (a === b) return true;
  return (
    !!a &&
    !!b &&
    a.constructor === RichText &&
    b.constructor === RichText &&
    a.plain === b.plain &&
    a.end === b.end &&
    a.tabSize === b.tabSize &&
    a.justify === b.justify &&
    a.overflow === b.overflow &&
    a.noWrap === b.noWrap &&
    a.direction === b.direction &&
    sameStyle(a.style, b.style) &&
    a.spans.length === b.spans.length &&
    a.spans.every((s, i) => {
      const other = b.spans[i]!;
      return (
        s === other ||
        (s.start === other.start &&
          s.end === other.end &&
          sameStyle(s.style, other.style))
      );
    })
  );
}

function sameCell(a: LaidCell, b: LaidCell): boolean {
  return (
    a.fill?.justify === b.fill?.justify &&
    a.fill?.truncate === b.fill?.truncate &&
    (a.pendingWidths === b.pendingWidths ||
      (!!a.pendingWidths &&
        !!b.pendingWidths &&
        a.pendingWidths.length === b.pendingWidths.length &&
        a.pendingWidths.every((w, i) => w === b.pendingWidths![i]))) &&
    sameText(a.text, b.text) &&
    sameText(a.lead, b.lead) &&
    sameText(a.trail, b.trail) &&
    sameEnds(a.placement, b.placement)
  );
}

export function fittedRow(
  cells: readonly LaidCell[],
  options: BuildLineOptions,
  previous?: FittedRow,
): FittedRow {
  if (
    previous &&
    sameLayoutOptions(previous.layoutOptions, options) &&
    previous.cells.length === cells.length &&
    cells.every((cell, i) => sameCell(cell, previous.cells[i]!))
  )
    return previous;
  const sized = new Map<LaidCell, RichText>();
  const wrapped = new Map<LaidCell, readonly number[]>();
  const origins: number[] = [];
  // [LAW:types-are-the-program] rich-js anchors name the text object. Each
  // fitted item needs its own identity even when two placements share text.
  const items = fitRow(cells, options, wrapped, sized, origins).map((item) => ({
    ...item,
    owner: item.owner.copy(),
  }));
  const owners = items.map((item) => item.owner);
  return {
    cells,
    owners,
    origins,
    sized,
    wrapped,
    layoutOptions: {
      width: options.width,
      wrap: options.wrap,
      padding: options.padding,
      endcaps: options.endcaps,
      separator: options.separator,
      colorCompatibility: options.colorCompatibility,
    },
    strip: preparePlacedStrip(items, options),
  };
}
