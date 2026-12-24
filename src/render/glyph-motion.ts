import {
  EASES,
  backspace,
  scramble,
  typewriter,
  type Timing,
  type GlyphCell,
  type GlyphTransition,
} from "@promptctl/rich-js";
import { draws, seedFraction } from "../utils/seed.js";
import { assemble, type Cue, type Solid } from "./choreography.js";
import type { Glyph } from "./picture.js";
import type { Section } from "./sections.js";
import { ROW_MARK } from "./row-marks.js";

// [LAW:single-enforcer] Joins are fitted paint owned by a section, but are
// outside its label's typing order. Zero-column marks have no keystroke. The
// row mark pads a cell and is no letter of its label: it holds its place
// through every motion, so each row Claude prints carries it in every frame.
const labelCell = ({ part, from, to, text }: Glyph) =>
  part?.kind !== "join" && to > from && text !== ROW_MARK;

export function hasLabel({ glyphs }: Section): boolean {
  return glyphs.some(
    (glyph) => labelCell(glyph) && glyph.ink !== undefined && glyph.text.trim(),
  );
}

interface FittedGlyphCell extends GlyphCell {
  readonly slot: Glyph;
}

const CURSOR_TRAIL = "█▓▒░";
// Leave a brief cursor hold after the final erase
// so even a one-glyph label has a visible backspace before it clears.
const ERASE_FRACTION = 0.8;

interface GlyphSample {
  readonly cells: readonly FittedGlyphCell[];
  readonly seconds: number;
  readonly elapsed: number;
  readonly seed: number;
}

// [LAW:types-are-the-program] A space can still carry fitted paper.
// An erased cell leaves a hole in the surface.
type Letter = string | null;
type GlyphPaint = (sample: GlyphSample) => Letter[];
// [LAW:one-type-per-behavior] Every cue direction supplies paint. A new
// direction cannot silently inherit the erase.
type GlyphMotion = Readonly<Record<Cue["kind"], GlyphPaint>>;

// [LAW:one-source-of-truth] The cue supplies eased travel. Rich reads that
// position linearly, independent of the number of frames delivered.
export function glyphEffect(
  make: (timing: Timing, seed: number) => GlyphTransition,
): GlyphPaint {
  return ({ cells, seconds, elapsed, seed }) => {
    const transition = make({ seconds, ease: EASES.linear }, seed);
    const paint = transition.effect({ cells, asciiOnly: false }).at(elapsed);
    return cells.map((cell) => {
      const text = paint(cell);
      return text === cell.glyph || text.trim() ? text : null;
    });
  };
}

// [LAW:composability] The statusline client drops blank lines. Give every
// wrapped line its own keystrokes on the same label clock.
export function perRow(paint: GlyphPaint): GlyphPaint {
  return (draw) => {
    const { cells } = draw;
    const rows: FittedGlyphCell[][] = [];
    for (const cell of cells) {
      if (cell.row !== rows.at(-1)?.[0]?.row) rows.push([]);
      const line = rows.at(-1)!;
      line.push({ ...cell, index: line.length });
    }
    return rows.flatMap((cells) => paint({ ...draw, cells }));
  };
}

// [LAW:single-enforcer] Rich blanks a missing cell with ordinary spaces.
// Mark existing spaces at their fitted width so the cursor keeps stepping
// across a gap between words in either direction.
export function shadedCursor(paint: GlyphPaint): GlyphPaint {
  return (draw) => {
    const cells = draw.cells.map((cell) =>
      cell.glyph.trim()
        ? cell
        : { ...cell, glyph: "\u00a0".repeat(cell.slot.to - cell.slot.from) },
    );
    const sampled = paint({ ...draw, cells });
    const first = cells.find(({ glyph, index }) => glyph !== sampled[index]);
    const shown = sampled.map((text, index) =>
      text === cells[index]!.glyph ? draw.cells[index]!.glyph : text,
    );
    if (first === undefined) return shown;
    const { slot: start } = first;
    let column = start.from;
    for (let i = first.index; i < cells.length; i++) {
      const glyph = cells[i]!.slot;
      const offset = column - start.from;
      if (
        glyph.row !== start.row ||
        glyph.from !== column ||
        offset >= CURSOR_TRAIL.length ||
        shown[i] !== null
      )
        break;
      shown[i] = CURSOR_TRAIL.slice(offset, glyph.to - start.from).padEnd(
        glyph.to - column,
      );
      column = glyph.to;
    }
    return shown;
  };
}

// [LAW:composability] A schedule assigns deadlines to placements. The
// effects describe the glyphs at each position along those intervals.
export interface GlyphAnimation {
  readonly schedule: typeof assemble;
  readonly glyphs: GlyphMotion;
}

const erase = shadedCursor(
  glyphEffect((timing) =>
    backspace({ ...timing, seconds: timing.seconds * ERASE_FRACTION }),
  ),
);

// [LAW:composability] Reverse the label deadlines without reversing
// keystrokes inside a label. Either order accepts any glyph paint.
export const labelOrders = {
  forward: assemble,
  reverse: (labels, seed) => assemble(labels.toReversed(), seed),
} satisfies Record<string, typeof assemble>;

export const glyphPaints = {
  scramble: { enter: glyphEffect(scramble), exit: erase },
  typeIn: { enter: perRow(shadedCursor(glyphEffect(typewriter))), exit: erase },
} satisfies Record<string, GlyphMotion>;

// [LAW:one-type-per-behavior] Both presentations paint the same fitted
// glyph identities, including after projection into pixel coordinates.
export function paintGlyphs(
  motion: GlyphMotion,
  solids: readonly Solid[],
): ReadonlyMap<Glyph["id"], Letter> {
  const paint = new Map<Glyph["id"], Letter>();
  for (const solid of solids) {
    const { glyphs } = solid.section;
    for (const glyph of glyphs) paint.set(glyph.id, glyph.text);
    if (solid.phase !== "moving") continue;
    const { cue, progress } = solid;
    const draw = draws(cue.seed);
    const cells: FittedGlyphCell[] = glyphs
      .filter(labelCell)
      .map((slot, index) => ({
        slot,
        glyph: slot.text,
        index,
        row: slot.row,
        col: slot.from,
        seed: draw(`${slot.row}:${slot.from}`),
        anchor: undefined,
        boxFrame: undefined,
      }));
    const seconds = (cue.end - cue.start) / 1000;
    const shown = motion[cue.kind]({
      cells,
      seconds,
      elapsed: progress * seconds,
      seed: seedFraction(cue.seed),
    });
    // [LAW:one-source-of-truth] A pending keystroke still owns its paper
    // and action. Backspace releases both, including on blank columns.
    for (const [index, text] of shown.entries()) {
      const { slot } = cells[index]!;
      paint.set(
        slot.id,
        text === null && cue.kind === "enter"
          ? " ".repeat(slot.to - slot.from)
          : text,
      );
    }
  }
  return paint;
}
