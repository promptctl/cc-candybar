import { ColorDepth, FlexStrip, RichText, SEPARATOR_STYLES, type StripPart } from "@promptctl/rich-js";
import { partKey, type Part } from "../../../src/render/part";
import { pictureOf, inPixels, type Rect } from "../../../src/render/picture";
import { placementsOf, type Section } from "../../../src/render/sections";
import { textOn } from "../../../src/themes/decor";
import { cut } from "./matter";
import { referenceSeed, type InkFrame } from "./sequence";
import { paletteForThemeName } from "../../../src/themes/palette-resolvers";
import { seedByCodePoint, seedIndex } from "../../../src/utils/seed";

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
function service(healthy: boolean, tokens: number, cell: number, compact: boolean, segmentCount: number) {
  const theme = paletteForThemeName("rose-pine");
  const percent = Math.round(100 * tokens / budget).toString().padStart(3);
  function item(key: string, text: string, shade: string) {
    const bg = theme.get(shade)!;
    const style = textOn(theme, bg, depth).hex + " on " + bg.hex;
    return { key, content: new RichText(" " + text + " ", { style, end: "" }) };
  }
  const reading = count(tokens).padStart(5);
  function statusRows() {
    // Each row starts with six readings. Splitting a label from its
    // value gives both their own seam and start in Candybar's scheduler.
    const metrics = [
      [["app", healthy ? "Juiced" : "WebKit"], ["HTTP", healthy ? "200" : "503"],
        ["git", healthy ? "main" : "dev"], ["build", healthy ? "pass" : "fail"],
        ["CI", healthy ? "4/4" : "2/4"], ["env", healthy ? "prod" : "test"]],
      [["LLM", "Qwen"], ["tokens", reading], ["ctx", percent + "%"],
        ["age", healthy ? "8m" : "2m"], ["rate", healthy ? "68/s" : "23/s"], ["RAM", healthy ? "4GB" : "9GB"]],
      [["API", healthy ? "v2.8" : "v2.7"], ["p50", healthy ? "21ms" : "92ms"],
        ["p99", healthy ? "86ms" : "2.1s"], ["RPS", healthy ? "810" : "126"],
        ["CPU", healthy ? "38%" : "87%"], ["GPU", healthy ? "62%" : "32%"]],
      [["tools", healthy ? "8/8" : "6/8"], ["queue", healthy ? "00" : "10"],
        ["jobs", healthy ? "120" : "048"], ["pass", healthy ? "120" : "042"],
        ["fail", healthy ? "00" : "06"], ["warn", healthy ? "01" : "12"]],
    ] as const;
    const shades = ["primary", "success", "warning", "secondary-lighten-2", "accent", "error-lighten-2"];
    const rowCount = segmentCount <= 18 ? 2 : segmentCount <= 24 ? 3 : 4;
    return metrics.slice(0, rowCount).map((pairs, row) => {
      const split = segmentCount / rowCount - pairs.length;
      const entries = pairs.flatMap(([key, value], index) => index < split
        ? [{ key: key + "-label", text: key }, { key, text: value }]
        : [{ key, text: key + " " + value }]);
      const offset = 2 * row + (healthy ? 1 : 0);
      return entries.map(({ key, text }, i) => item(key, text, shades[(i + offset) % shades.length]!));
    });
  }
  const meter = item("tokens", reading + " tokens", healthy ? "accent" : "accent-darken-1");
  const rows = segmentCount ? statusRows() : compact ? [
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
    x: from * cell - Math.floor(width / 2), y: (row + 1 - rows.length / 2) * rowHeight, w: (to - from) * cell, h: rowHeight,
  }));
}

export function labels(healthy: boolean, tokens: number, compact: boolean, cell: number, segmentCount = 0) {
  return [...placementsOf(service(healthy, tokens, cell, compact, segmentCount)).values()];
}

// [LAW:one-source-of-truth] Both neighbors see the fitted separator cell.
// Its silhouette belongs to the left and its complement to the right.
// Each row interval is used for mass, visibility AND vacant-space queries.
export function artwork(healthy: boolean, tokens: number, compact: boolean, cell: number, tip: number[], seed = referenceSeed, segmentCount = 0) {
  const picture = service(healthy, tokens, cell, compact, segmentCount);
  const sections = [...placementsOf(picture).values()];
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
  return { picture, sections, sites, bounds, meter, button: bodies[meter]!,
    width: Math.max(...bounds.map((b) => b.w)),
    extent: Math.max(...bounds.flatMap((b) => [Math.abs(b.x), b.x + b.w])) * 2,
    height: rowHeight * sections.length,
  };
}

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#$%&*+<=>?@";

export function letters(section: Section, seed: number) {
  // [LAW:decomposition] RichJS ties flicker to its transition clock.
  // Sample by draw number instead, keeping the fitted width of wide glyphs.
  let length = 0;
  const glyphs = section.glyphs.filter((g) => g.part?.kind === "body").map((g) => {
    const keys = Array.from({ length: g.to - g.from }, (_, i) => seedByCodePoint(seed, g.row + ":" + (g.from + i)));
    return { ...g, keys, order: g.ink ? ++length : 0 };
  });
  return { glyphs, at(frame?: InkFrame) {
    if (!frame) return glyphs.map((g) => g.text);
    // Order zero is whitespace, including during negative anticipation.
    const settled = Math.max(0, Math.floor(length * frame.resolved));
    return glyphs.map(({ order, text, keys }) => order <= settled ? text :
      keys.map((key) => alphabet[seedIndex(key + frame.draw, alphabet.length)]).join(""));
  } };
}
