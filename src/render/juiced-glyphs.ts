import {
  EASES,
  backspace,
  scramble,
  type GlyphCell,
  type GlyphTransition,
} from "@promptctl/rich-js";
import { keyedSeed, mixSeed } from "../utils/seed.js";
import type { Cue, Solid } from "./choreography.js";
import type { Frame, Row } from "./frame.js";
import { pictureOf, type Glyph } from "./picture.js";
import type { Section } from "./sections.js";

// [LAW:single-enforcer] Joins are fitted paint owned by a section, but are
// outside its label's typing order. Zero-column marks have no keystroke.
const labelGlyphs = ({ glyphs }: Section) =>
  glyphs.filter(({ part, from, to }) => part?.kind !== "join" && to > from);

export function hasLabel(section: Section): boolean {
  return labelGlyphs(section).some(
    ({ ink, text }) => ink !== undefined && text.trim(),
  );
}

interface FittedGlyphCell extends GlyphCell {
  readonly slot: Glyph;
}

const CURSOR_TRAIL = "█▓▒░";
// Leave a brief cursor hold after the final erase
// so even a one-glyph label has a visible backspace before it clears.
const ERASE_FRACTION = 0.8;
const SEED_RANGE = 2 ** 32;

// [LAW:decomposition] Rich decides which glyphs backspace has erased.
// The cursor can shade only the erased columns on that physical row.
function shadeCursor(cells: readonly FittedGlyphCell[], shown: string[]): void {
  const first = cells.find(({ glyph, index }) => glyph !== shown[index]);
  if (first === undefined) return;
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
}

interface GlyphSample {
  readonly cells: readonly FittedGlyphCell[];
  readonly seconds: number;
  readonly elapsed: number;
  readonly seed: number;
}

function readGlyphs(
  transition: GlyphTransition,
  { cells, elapsed }: GlyphSample,
): string[] {
  return cells.map(transition.effect({ cells, asciiOnly: false }).at(elapsed));
}

// [LAW:one-type-per-behavior] Each direction owns its glyph effect and any
// associated paint. Adding to the choreography cannot default to backspace.
const glyphMotion = {
  enter: (draw) =>
    readGlyphs(
      scramble({ seconds: draw.seconds, ease: EASES.linear }, draw.seed),
      draw,
    ),
  exit: (draw) => {
    const shown = readGlyphs(
      backspace({ seconds: draw.seconds * ERASE_FRACTION, ease: EASES.linear }),
      draw,
    );
    shadeCursor(draw.cells, shown);
    return shown;
  },
} satisfies Record<Cue["kind"], (draw: GlyphSample) => string[]>;

// [LAW:one-type-per-behavior] One glyph sample supplies both presentations.
// The cue owns the easing and the elapsed interval, so Rich samples it linearly.
function paintGlyphs(
  solids: readonly Solid[],
): ReadonlyMap<Glyph["id"], string> {
  const paint = new Map<Glyph["id"], string>();
  for (const solid of solids) {
    const { glyphs } = solid.section;
    for (const glyph of glyphs) paint.set(glyph.id, glyph.text);
    if (solid.phase !== "moving") continue;
    const { cue, progress } = solid;
    const cells: FittedGlyphCell[] = labelGlyphs(solid.section).map(
      (slot, index) => ({
        slot,
        glyph: slot.text,
        index,
        row: slot.row,
        col: slot.from,
        seed:
          mixSeed(keyedSeed(cue.seed, `${slot.row}:${slot.from}`)) / SEED_RANGE,
        anchor: undefined,
        boxFrame: undefined,
      }),
    );
    const seconds = (cue.end - cue.start) / 1000;
    const shown = glyphMotion[cue.kind]({
      cells,
      seconds,
      elapsed: progress * seconds,
      seed: cue.seed / SEED_RANGE,
    });
    for (const { index, slot } of cells) paint.set(slot.id, shown[index]!);
  }
  return paint;
}

// [LAW:single-enforcer] Keep each original run boundary. Equal looks do not
// authorize joining across a styled Unicode cluster or independently bound link.
function paintRow<Link>(
  row: Frame<Link>["rows"][number],
  glyphs: readonly Glyph[],
  paint: ReadonlyMap<Glyph["id"], string>,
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
      const shown = paint.get(glyph.id);
      // A departed or not-yet-admitted solid leaves unstyled space.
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
export function juicedPicture<Link>(frame: Frame<Link>) {
  const picture = pictureOf(frame.rows);
  return {
    picture,
    paint(solids: readonly Solid[]): Frame<Link> {
      const paint = paintGlyphs(solids);
      return {
        ...frame,
        rows: frame.rows.map((row, i) =>
          paintRow(row, picture.lines[i]!, paint),
        ),
      };
    },
  };
}
