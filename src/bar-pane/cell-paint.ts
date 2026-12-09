import { cellLen, graphemes, OSC8 } from "@promptctl/rich-js";

// The pane sees the signed ANSI produced by encodeAnsi. Keep the exact OSC 8
// and SGR bytes the producer used, so a targeted write restores the glyph's
// links and colors independently of the terminal's current cursor location.
const formatting = new RegExp(OSC8.source + "|\\x1b\\[[0-9;:]*m", "g");
const RESET = "\x1b[0m";
const CLOSE_LINK = "\x1b]8;;\x1b\\";

interface Glyph {
  readonly text: string;
  readonly style: string;
  readonly link: string;
  readonly column: number;
}

function glyphsOf(line: string, columns: number) {
  const spans: Array<{ end: number; style: string; link: string }> = [];
  let plain = "";
  let style = "";
  let link = "";
  let start = 0;
  const append = (text: string) => {
    if (!text) return;
    plain += text;
    spans.push({ end: plain.length, style, link });
  };
  for (const match of line.matchAll(formatting)) {
    append(line.slice(start, match.index));
    if (match[2] !== undefined) link = match[2] ? match[0] : "";
    else if (match[0] === RESET || match[0] === "\x1b[m") style = "";
    else style += match[0];
    start = match.index + match[0].length;
  }
  append(line.slice(start));
  // A control that moves the cursor, a style that spills into the next line,
  // or a partial grapheme needs the terminal's ordinary whole-frame replay.
  if (style || link || /\p{Cc}/u.test(plain)) return;
  const glyphs = new Map<number, Glyph>();
  let column = 0,
    offset = 0,
    spanIndex = 0;
  for (const text of graphemes(plain)) {
    const span = spans[spanIndex]!;
    const width = cellLen(text);
    offset += text.length;
    if (width === 0 || offset > span.end || column + width > columns) return;
    glyphs.set(column, { text, column, style: span.style, link: span.link });
    column += width;
    if (offset === span.end) spanIndex++;
  }
  return { glyphs, width: column };
}

// A changed run starts at the new glyph's first terminal cell. A narrow
// replacement of a wide glyph also repaints whatever now occupies its tail.
export function changedCells(
  before: string,
  after: string,
  row: number,
  columns: number,
): string | undefined {
  const prior = glyphsOf(before, columns);
  const next = glyphsOf(after, columns);
  if (!prior || !next) return;
  const output: string[] = [];
  let pending: Glyph | undefined;
  let text = "";
  const flush = () => {
    if (!pending) return;
    output.push(
      `\x1b[${row};${pending.column + 1}H`,
      pending.link,
      pending.style,
      text,
      pending.style ? RESET : "",
      pending.link ? CLOSE_LINK : "",
    );
    pending = undefined;
    text = "";
  };
  for (const glyph of next.glyphs.values()) {
    const old = prior.glyphs.get(glyph.column);
    if (
      old &&
      old.text === glyph.text &&
      old.style === glyph.style &&
      old.link === glyph.link
    ) {
      flush();
      continue;
    }
    if (
      !pending ||
      pending.link !== glyph.link ||
      pending.style !== glyph.style
    ) {
      flush();
      pending = glyph;
    }
    text += glyph.text;
  }
  flush();
  if (next.width < prior.width)
    output.push(`\x1b[${row};${next.width + 1}H`, RESET, "\x1b[K");
  return output.join("");
}
