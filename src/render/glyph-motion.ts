import {
  EASES,
  backspace,
  scramble,
  typewriter,
  type Timing,
  type GlyphCell,
  type GlyphTransition,
} from "@promptctl/rich-js";
import { keyedSeed, mixSeed, seedFraction } from "../utils/seed.js";
import { assemble, type Cue, type Solid } from "./choreography.js";
import type { Frame, Row } from "./frame.js";
import { pictureOf, type Glyph } from "./picture.js";
import type { Section } from "./sections.js";

// [LAW:single-enforcer] Joins are fitted paint owned by a section, but are
// outside its label's typing order. Zero-column marks have no keystroke.
const labelCell = ({ part, from, to }: Glyph) =>
  part?.kind !== "join" && to > from;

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

type GlyphPaint = (sample: GlyphSample) => string[];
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
    return cells.map(
      transition.effect({ cells, asciiOnly: false }).at(elapsed),
    );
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
        shown[i]!.trim()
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

export const scrambleIn: GlyphAnimation = {
  schedule: assemble,
  glyphs: { enter: glyphEffect(scramble), exit: erase },
};

// Reverse the deadlines in fitted reading order, so even after a wrap
// the final label settles first. Each label still types left to right.
export const typeIn: GlyphAnimation = {
  schedule: (labels, seed) => assemble(labels.toReversed(), seed),
  glyphs: { enter: perRow(shadedCursor(glyphEffect(typewriter))), exit: erase },
};

// [LAW:one-type-per-behavior] Both presentations paint the same fitted
// glyph identities, including after projection into pixel coordinates.
function paintGlyphs(
  motion: GlyphMotion,
  solids: readonly Solid[],
): ReadonlyMap<Glyph["id"], string> {
  const paint = new Map<Glyph["id"], string>();
  for (const solid of solids) {
    const { glyphs } = solid.section;
    for (const glyph of glyphs) paint.set(glyph.id, glyph.text);
    if (solid.phase !== "moving") continue;
    const { cue, progress } = solid;
    const cells: FittedGlyphCell[] = glyphs
      .filter(labelCell)
      .map((slot, index) => ({
        slot,
        glyph: slot.text,
        index,
        row: slot.row,
        col: slot.from,
        seed: seedFraction(
          mixSeed(keyedSeed(cue.seed, `${slot.row}:${slot.from}`)),
        ),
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
    for (const { index, slot } of cells) paint.set(slot.id, shown[index]!);
  }
  return paint;
}

// [LAW:single-enforcer] Keep each original run boundary. Equal looks do not
// authorize joining across a styled Unicode cluster or independently bound link.
type Uncovered = "keep" | "clear";

function paintRow<Link>(
  row: Frame<Link>["rows"][number],
  glyphs: readonly Glyph[],
  paint: ReadonlyMap<Glyph["id"], string>,
  uncovered: Uncovered,
): Frame<Link>["rows"][number] {
  const runs: Array<Row<Link>["runs"][number]> = [];
  let index = 0;
  let end = 0;
  for (const run of row.runs) {
    end += run.text.length;
    const pieces: Array<{ visible: boolean; text: string }> = [];
    for (
      let glyph = glyphs[index];
      glyph && glyph.offset < end;
      glyph = glyphs[++index]
    ) {
      const shown =
        paint.get(glyph.id) ?? (uncovered === "keep" ? glyph.text : undefined);
      // A departed solid leaves unstyled space. Startup draws over the bar
      // and leaves all other runs, including blank actions, in place.
      const visible = shown !== undefined;
      const text = shown ?? " ".repeat(glyph.to - glyph.from);
      const last = pieces.at(-1);
      if (last?.visible === visible) last.text += text;
      else pieces.push({ visible, text });
    }
    for (const { visible, text } of pieces) {
      if (text) runs.push(visible ? { ...run, text } : { text });
    }
  }
  return { ...row, runs };
}

// [LAW:one-source-of-truth] Start from the live frame, before either
// encoder resolves its styles and links. A WebKit projection of the picture
// keeps glyph identities, so it can use the same styled frame as ANSI.
export function glyphPicture<Link>(frame: Frame<Link>, motion: GlyphMotion) {
  const picture = pictureOf(frame.rows);
  return {
    picture,
    paint(
      solids: readonly Solid[],
      uncovered: Uncovered = "clear",
    ): Frame<Link> {
      const paint = paintGlyphs(motion, solids);
      return {
        ...frame,
        rows: frame.rows.map((row, i) =>
          paintRow(row, picture.lines[i]!, paint, uncovered),
        ),
      };
    },
  };
}
