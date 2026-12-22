import { ColorDepth, EASES, FlexStrip, RichText, SEPARATOR_STYLES, scramble, type GlyphCell,
  type StripPart } from "@promptctl/rich-js";
import { partKey, type Part } from "../../../src/render/part";
import { pictureOf, inPixels, type Rect } from "../../../src/render/picture";
import { placementsOf, type Section } from "../../../src/render/sections";
import { textOn } from "../../../src/themes/decor";
import { cut } from "./matter";
import { referenceSeed } from "./sequence";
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
  const meter = item("tokens", count(tokens).padStart(5) + " tokens", healthy ? "accent" : "accent-darken-1");
  const rows = compact ? [
    [item("renderer", healthy ? "Juiced" : "WebKit", "secondary"),
      item("tests", healthy ? "4✓ 0✕" : "2✓ 2✕", healthy ? "success" : "error"),
      item("health", healthy ? "/health 200" : "/health 503", healthy ? "primary" : "warning")],
    [item("model", healthy ? "Qwen 2.5" : "Qwen", "accent"),
      meter,
      item("context", percent + "%", "accent-darken-1")],
  ] : [
    [
      item("renderer", healthy ? "🍫 Juiced" : "🍫 WebKit", healthy ? "secondary-darken-1" : "primary-darken-3"),
      item("server", "● Running", healthy ? "success" : "secondary-lighten-3"),
      healthy ? item("deploy", "v2.8 live", "success-lighten-1") : item("boot", "Boot · 1 warn", "warning"),
      item("tests", healthy ? "Tests  4✓  0✕" : "Tests  2✓  2✕", healthy ? "primary" : "error"),
      item("health", healthy ? "/health 200" : "/health 503", healthy ? "primary-lighten-1" : "error-lighten-1"),
    ],
    [
      item("model", "✱ Qwen2.5 Coder", healthy ? "warning" : "accent"),
      item("tool", healthy ? "✓ Test passed" : "✓ Test", healthy ? "warning-lighten-1" : "accent-lighten-1"),
      meter,
      ...healthy ? [] : [item("task", "Ready", "accent")],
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
  const width = Math.max(...picture.lines.map((line) => line.at(-1)!.to)) * cell;
  return inPixels(picture, ({ from, to, row }) => ({
    x: from * cell - Math.floor(width / 2), y: row * rowHeight, w: (to - from) * cell, h: rowHeight,
  }));
}

export function labels(healthy: boolean, tokens: number, compact: boolean, cell: number) {
  return [...placementsOf(service(healthy, tokens, cell, compact)).values()];
}

// [LAW:one-source-of-truth] Both neighbors see the fitted separator cell.
// Its silhouette belongs to the left and its complement to the right.
// Each row interval is used for mass, visibility AND vacant-space queries.
export function artwork(healthy: boolean, tokens: number, compact: boolean, cell: number, tip: number[], seed = referenceSeed) {
  const sections = labels(healthy, tokens, compact, cell);
  const bounds: Rect[] = [], bodies: Rect[] = [];
  const sites = sections.map((section) => {
    const box = section.boxes[0]!;
    const body = section.glyphs.filter((g) => g.part?.kind === "body");
    const first = body[0]!.box, last = body.at(-1)!.box;
    if (section.boxes.length !== 1 || first.x !== box.x + cell || last.x + last.w + cell !== box.x + box.w)
      throw Error("Expected one Powerline body between two arrows");
    bounds.push(box);
    bodies.push({ ...first, w: last.x + last.w - first.x });
    const rows = tip.map((offset, y) => ({ x: box.x + offset, y: box.y + y, w: box.w - cell, h: 1 }));
    return cut(box, rows, seed);
  });
  const meter = sections.findIndex(({ key }) => key === "tokens");
  if (meter < 0) throw Error("The fitted service row has no token meter");
  return { sections, sites, bounds, meter, button: bodies[meter]!,
    width: Math.max(...bounds.map((b) => b.w)),
    extent: Math.max(...bounds.flatMap((b) => [Math.abs(b.x), b.x + b.w])) * 2,
    height: rowHeight * sections.length,
  };
}

export function letters(section: Section, seed: number) {
  const glyphs = section.glyphs.filter((g) => g.part?.kind === "body");
  const noise = draws(seed);
  const cells: GlyphCell[] = glyphs.map(({ text, row, from }, index) => ({
    glyph: text, row, col: from, index, seed: noise(row + ":" + from),
    anchor: undefined, boxFrame: undefined,
  }));
  // [LAW:one-source-of-truth] The layer owns elapsed seconds. Sample the
  // RichJS curve on its unit interval, including custom entrance durations.
  const effect = scramble({ seconds: 1, ease: EASES.linear }, seedFraction(seed))
    .effect({ cells, asciiOnly: false });
  return { glyphs, at(progress: number) {
    const paint = effect.at(progress);
    return cells.map((cell) => paint(cell));
  } };
}
