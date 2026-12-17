import type { Frame, Row } from "./frame.js";
import { sample, type Solid } from "./choreography.js";
import { hasLabel, paintGlyphs, type GlyphAnimation } from "./glyph-motion.js";
import { pictureOf, type Glyph } from "./picture.js";
import { changingSections, type Section } from "./sections.js";

// [LAW:one-source-of-truth] A replay retains the fit. A live draw can
// replace it while keeping the assembly bound on the first accepted frame.
export function fitEntrance<Link>(
  frame: Frame<Link>,
  motion: GlyphAnimation,
  timing: number | ReturnType<GlyphAnimation["schedule"]>,
) {
  const scene = glyphPicture(frame, motion.glyphs);
  const { incoming } = changingSections(
    { units: "cells", lines: [] },
    scene.picture,
    "all",
  );
  const labels = incoming.filter(hasLabel);
  const assembly =
    typeof timing === "number" ? motion.schedule(labels, timing) : timing;
  const plan = assembly(labels);
  return {
    assembly,
    plan,
    at(elapsed: number) {
      const { solids, nextSolid } = sample(plan, elapsed);
      return {
        frame: nextSolid === Infinity ? frame : scene.paint(solids, labels),
        nextSolid,
      };
    },
  };
}

// [LAW:single-enforcer] Keep each original run boundary. Equal looks do not
// authorize joining across a styled Unicode cluster or independently bound link.
function paintRow<Link>(
  row: Frame<Link>["rows"][number],
  glyphs: readonly Glyph[],
  paint: ReturnType<typeof paintGlyphs>,
  participants: ReadonlySet<Glyph["id"]> | undefined,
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
      const letter = paint.get(glyph.id);
      // [LAW:effects-at-boundaries] Claude trims each line and drops empty
      // ones, even in a colorless terminal. A blank Braille cell reserves
      // the future label's columns without publishing its action early.
      const pending = letter === undefined && participants?.has(glyph.id);
      const shown =
        letter === undefined && participants && !pending ? glyph.text : letter;
      const visible = shown != null;
      const text =
        shown ?? (pending ? "\u2800" : " ").repeat(glyph.to - glyph.from);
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
// encoder resolves its styles and links.
export function glyphPicture<Link>(
  frame: Frame<Link>,
  motion: GlyphAnimation["glyphs"],
) {
  const picture = pictureOf(frame.rows);
  return {
    picture,
    paint(
      solids: readonly Solid[],
      participants?: readonly Section[],
    ): Frame<Link> {
      const paint = paintGlyphs(motion, solids);
      const covered =
        participants &&
        new Set(participants.flatMap((s) => s.glyphs.map((g) => g.id)));
      return {
        ...frame,
        rows: frame.rows.map((row, i) =>
          paintRow(row, picture.lines[i]!, paint, covered),
        ),
      };
    },
  };
}
