import { OSC8 } from "@promptctl/rich-js";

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
  // A control that moves the cursor or formatting that spills into the next
  // line needs the terminal's ordinary whole-frame replay.
  if (style || link || /\p{Cc}/u.test(plain)) return;
  // tmux can override an individual Unicode code point's width. Even its
  // defaults differ across versions for emoji and variation selectors. Let
  // tmux advance its own cursor wherever a row uses such text.
  if (/[^ -~]/u.test(plain) || plain.length > columns) return "row";
  const glyphs = new Map<number, Glyph>();
  let spanIndex = 0;
  for (let column = 0; column < plain.length; column++) {
    const span = spans[spanIndex]!;
    glyphs.set(column, {
      text: plain[column]!,
      column,
      style: span.style,
      link: span.link,
    });
    if (column + 1 === span.end) spanIndex++;
  }
  return { glyphs, width: plain.length };
}

// A terminal-controlled width needs a replay from the start of its row.
// Unrecognised controls can affect other rows and need a full paint.
export function changedCells(
  before: string,
  after: string,
  row: number,
  columns: number,
  replayRow: string,
): string | undefined {
  const prior = glyphsOf(before, columns);
  const next = glyphsOf(after, columns);
  if (!prior || !next) return;
  if (prior === "row" || next === "row") return replayRow;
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
