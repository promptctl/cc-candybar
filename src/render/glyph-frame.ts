import type { Frame, Row } from "./frame.js";
import type { Solid } from "./choreography.js";
import { paintGlyphs, type GlyphAnimation } from "./glyph-motion.js";
import { pictureOf, type Glyph } from "./picture.js";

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
export function glyphPicture<Link>(
  frame: Frame<Link>,
  motion: GlyphAnimation["glyphs"],
) {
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
