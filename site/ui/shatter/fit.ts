import { ColorDepth, EASES, FlexStrip, RichText, SEPARATOR_STYLES, scramble, type GlyphCell,
  type StripPart } from "@promptctl/rich-js";
import { partKey, type Part } from "../../../src/render/part";
import { pictureOf, inPixels, type Glyph } from "../../../src/render/picture";
import { changingSections, type Section } from "../../../src/render/sections";
import { textOn } from "../../../src/themes/decor";
import { duration, ignition, type World } from "./matter";
import { paletteForThemeName } from "../../../src/themes/palette-resolvers";
import { draws, seedFraction } from "../../../src/utils/seed";

export const rowHeight = 30;
export const budget = 4096;
export const count = (tokens: number) => tokens.toLocaleString("en-US");
const depth = ColorDepth.TRUECOLOR;

// [LAW:parse-dont-validate] A cap needs at least one fitted owner.
function ownership(part: StripPart<string>): Part {
  if (part.kind === "space") throw Error("Unexpected space in a gapless strip");
  if (part.kind === "body") return part;
  if (part.left === null) {
    if (part.right === null) throw Error("Unowned fitted join");
    return { kind: "join", right: part.right };
  }
  return { kind: "join", left: part.left, right: part.right ?? undefined };
}

// [LAW:one-source-of-truth] Two states of the service recipe. Fit even
// the end caps. The spans of the buttons alone would lose every divider.
function service(healthy: boolean, tokens: number, cell: number, compact: boolean) {
  const theme = paletteForThemeName("rose-pine");
  const percent = Math.round(100 * tokens / budget).toString().padStart(3);
  function item(key: string, text: string, shade: string) {
    const bg = theme.get(shade)!;
    const style = textOn(theme, bg, depth).hex + " on " + bg.hex;
    return { key, content: new RichText(" " + text + " ", { style, end: "" }) };
  }
  const meter = item("tokens", count(tokens) + " tokens", healthy ? "accent" : "accent-darken-1");
  const rows = compact ? [
    [item("renderer", healthy ? "Juiced" : "WebKit", "secondary"),
      item("tests", healthy ? "4✓ 0✕" : "2✓ 2✕", healthy ? "success" : "error"),
      item("health", healthy ? "/health 200" : "/health 503", healthy ? "primary" : "warning")],
    [item("model", "Qwen", "accent"),
      meter,
      item("context", percent + "%", "accent-darken-1")],
  ] : [
    [
      item("renderer", healthy ? "🍫 Juiced" : "🍫 WebKit", healthy ? "secondary-darken-1" : "primary-darken-3"),
      item("server", "● Running", healthy ? "success" : "secondary-lighten-3"),
      item("boot", healthy ? "Boot · 0 warn" : "Boot · 1 warn", healthy ? "success-lighten-1" : "warning"),
      item("tests", healthy ? "Tests  4✓  0✕" : "Tests  2✓  2✕", healthy ? "primary" : "error"),
      item("health", healthy ? "/health 200" : "/health 503", healthy ? "primary-lighten-1" : "error-lighten-1"),
    ],
    [
      item("model", "✱ Qwen2.5 Coder", healthy ? "warning" : "accent"),
      item("tool", "✓ Test", healthy ? "warning-lighten-1" : "accent-lighten-1"),
      meter,
      item("task", "Ready", healthy ? "error-lighten-1" : "accent"),
      item("context", "Context " + percent + "% used", healthy ? "error" : "accent-darken-2"),
    ],
  ];
  const picture = pictureOf(rows.map((entries) => {
    const fit = FlexStrip.fit(entries, {
      maxWidth: 84, gap: 0, separator: SEPARATOR_STYLES.powerline, colorSystem: depth,
    });
    if (fit.lines.length !== 1) throw Error("The service row no longer fits 84 columns");
    const runs = fit.lines[0]!.map(({ segment, part }) => {
      const style = segment.style!;
      const { color, bgcolor } = style.drawnColors(depth);
      return {
        text: segment.text, fg: color?.value?.hex, bg: bgcolor?.value?.hex,
        attrs: style.reverse ? ["reverse"] as const : [],
        [partKey]: ownership(part),
      };
    });
    return { runs };
  }), { background: "transparent" });
  return inPixels(picture, ({ from, to, row }) => ({
    x: from * cell, y: row * rowHeight, w: (to - from) * cell, h: rowHeight,
  }));
}

export function artwork(tokens: number, cell: number, compact = false) {
  const before = service(false, tokens, cell, compact);
  const after = service(true, tokens, cell, compact);
  const { outgoing, incoming } = changingSections(before, after, "all");
  const spans = outgoing.flatMap(({ key, boxes }, section) => {
    const other = incoming[section]!;
    if (other.key !== key || JSON.stringify(boxes) !== JSON.stringify(other.boxes))
      throw Error("Rest footprints differ for " + key);
    return boxes.map((box) => ({ ...box, section }));
  });
  const meter = outgoing.findIndex(({ key }) => key === "tokens");
  if (meter < 0) throw Error("The fitted service row has no token meter");
  const label = outgoing[meter]!.glyphs.filter((g) => g.part?.kind === "body");
  const first = label[0]!.box, last = label.at(-1)!.box;
  return {
    faces: [outgoing, incoming], spans, meter, button: { ...first, w: last.x + last.w - first.x },
    width: Math.max(...spans.map((p) => p.x + p.w)), height: rowHeight * before.lines.length,
  };
}

// [LAW:no-ambient-temporal-coupling] Cells change in reading order on their own clock.
// A different reading preserves the flicker phase. Joins have no keystrokes.
const scrambleSeconds = .94;

// [LAW:single-enforcer] Sample the control, the ink and the legend together.
// Only the current face on a fully assembled body can expose its action.
export function sample(world: World, at: number, scrambleInk: boolean, meter: number) {
  const poses = world.seek(at);
  const { time, wave } = world;
  const clocks = [0, 1].map((face) => wave.starts.map((_, section) => {
    const start = world.startOf(face, section);
    if (start === undefined || !scrambleInk) return undefined;
    const age = time - start;
    return age < scrambleSeconds ? age : undefined;
  }));
  let loose = false, returning = false, readable = true;
  for (let i = 0; i < poses.length; i++) {
    const p = poses[i]!;
    loose ||= p.state === "loose";
    returning ||= p.state === "captured";
    if (world.pieces[i]!.section === meter &&
        (p.state !== "bonded" || clocks[p.face]![meter] !== undefined)) readable = false;
  }
  const stage = loose ? (returning ? "Return" : "Rupture") : returning ? "Assembly" :
    time === 0 || time === duration ? "Ready" : time < ignition ? "Ignition" : "Cooling";
  return { time, poses, wave, clocks, stage, readable };
}

export type Frame = ReturnType<typeof sample>;
export function letters(section: Section, seed: number) {
  const glyphs = section.glyphs.filter((g) => g.part?.kind === "body");
  const noise = draws(seed);
  const cells: GlyphCell[] = glyphs.map(({ text, row, from }, index) => ({
    glyph: text, row, col: from, index, seed: noise(row + ":" + from),
    anchor: undefined, boxFrame: undefined,
  }));
  const effect = scramble({ seconds: scrambleSeconds, ease: EASES.linear }, seedFraction(seed))
    .effect({ cells, asciiOnly: false });
  return { glyphs, at(seconds: number) {
    const paint = effect.at(seconds);
    return cells.map((cell) => paint(cell));
  } };
}
