// A bounded reader over styled text. A position can fall inside a wrapped row:
// the toolbar reserves part of the last row, and the following page starts
// exactly where that shorter row ended. Offsets index the styled source.
import type { RichText } from "@promptctl/rich-js";
import { asCellCol, cellFit, cellLen, graphemes } from "@promptctl/rich-js";

export interface TextPosition {
  readonly line: number;
  readonly offset: number;
}

export const TEXT_START: TextPosition = { line: 0, offset: 0 };
export type ScrollSpeed = 1 | 2;
export interface PanelScroll {
  readonly top: TextPosition;
  readonly speed: ScrollSpeed;
  // Monotonic seconds at the control click. Null means manual scrolling.
  readonly since: number | null;
}

export const MANUAL_SCROLL: PanelScroll = {
  top: TEXT_START,
  speed: 1,
  since: null,
};

export interface PanelMove {
  readonly top: TextPosition;
  readonly speed: ScrollSpeed;
  readonly auto: boolean;
}

export interface TextPanelOptions {
  readonly width: number;
  readonly maxLines: number;
  readonly scroll: PanelScroll;
  readonly tick: number;
  readonly button: (
    label: string,
    to: PanelMove | null,
    description: string,
  ) => RichText;
  readonly extraControls?: (compact: boolean) => readonly RichText[];
  readonly background: RichText;
  readonly leading?: RichText;
}

export interface TextPanel {
  readonly rows: readonly RichText[];
  readonly top: TextPosition;
  // Seconds to the next line; Infinity when stopped or at the bottom.
  readonly nextIn: number;
}

function ordered(a: TextPosition, b: TextPosition): number {
  return a.line - b.line || a.offset - b.offset;
}

// The panel owns navigation; hosts can add controls (for example copy) and
// bind the supplied moves to their own action mechanism.
function toolbar(
  o: TextPanelOptions,
  top: TextPosition,
  width: number,
): RichText {
  const { speed, since } = o.scroll;
  const auto = since !== null;
  function make(compact: boolean): RichText {
    const controls: RichText[] = [];
    if (ordered(top, TEXT_START) !== 0)
      controls.push(
        o.button(
          compact ? "⤒" : "return to top",
          { top: TEXT_START, speed, auto },
          "return to top",
        ),
      );
    const box = auto ? "☑" : "☐";
    controls.push(
      o.button(
        compact ? box : box + " auto-scroll",
        { top, speed, auto: !auto },
        "toggle auto-scroll",
      ),
    );
    controls.push(
      o.button(
        compact ? String(speed) : speed === 1 ? "normal" : "slow",
        { top, speed: speed === 1 ? 2 : 1, auto },
        "change auto-scroll speed",
      ),
    );
    controls.push(...(o.extraControls?.(compact) ?? []));
    return controls.reduce(
      (row, control) => row.append(compact ? "" : " ").append(control),
      o.background.blankCopy(),
    );
  }
  const full = make(false);
  return full.cellLength <= width
    ? full
    : make(true).truncate(width, { marker: "" });
}

// Only the toolbar row has a variable right edge. Break at source whitespace
// if the next word fits a full row. A single overlong word folds between the
// graphemes rich-js measures. The next position comes from consuming source,
// so neither styling nor repeated words can confuse it.
function takeRow(
  text: RichText,
  start: TextPosition,
  room: number,
  nextRoom = room,
) {
  const rest = text.plain.slice(start.offset);
  const fitting = cellFit(rest, asCellCol(room));
  if (fitting.length === rest.length) {
    return {
      end: text.plain.length,
      next: { line: start.line + 1, offset: 0 },
    };
  }
  let end = fitting.length;
  if (end && !/^\s/u.test(rest.slice(end))) {
    const gap = /\s+\S*$/u.exec(fitting);
    if (gap && gap.index > 0) end = gap.index;
    else if (
      nextRoom > room &&
      cellLen(/^\S+/u.exec(rest)?.[0] ?? "") <= nextRoom
    )
      return { end: start.offset, next: start };
  }
  const offset = start.offset + end;
  const spaces = /^\s*/u.exec(text.plain.slice(offset))![0].length;
  const after = offset + spaces;
  return {
    end: offset,
    next:
      after === text.plain.length
        ? { line: start.line + 1, offset: 0 }
        : { line: start.line, offset: after },
  };
}

// On a one-column surface a double-width grapheme takes one visible ellipsis.
function pastGrapheme(text: RichText, from: TextPosition): TextPosition {
  const offset =
    from.offset + graphemes(text.plain.slice(from.offset))[0]!.length;
  return offset === text.plain.length
    ? { line: from.line + 1, offset: 0 }
    : { line: from.line, offset };
}

export function textPanel(
  content: readonly RichText[],
  o: TextPanelOptions,
): TextPanel {
  const width = Math.max(1, o.width);
  const height = Math.max(1, o.maxLines);
  const gutterWidth = width > 2 ? 1 : 0;
  const inset = width > 3 ? 1 : 0;
  const inner = width - inset - gutterWidth;
  // Normalize hard lines and tabs once. Their source positions remain stable
  // when a resize or a toolbar changes the room available on a physical row.
  const lines = content.flatMap((line) => line.copy().expandTabs().split("\n"));
  if (!lines.length) lines.push(o.background.blankCopy());
  const prefix = o.leading
    ?.copy()
    .truncate(Math.max(0, inner - 2), { marker: "" });
  const leadWidth = prefix?.cellLength ?? 0;
  const toolAt = (top: TextPosition) =>
    toolbar(o, top, Math.max(0, inner - 2 - (height === 1 ? leadWidth : 0)));
  const firstTools = toolAt(TEXT_START);
  const tools = toolAt({ line: 1, offset: 0 });
  // Reserve room before taking text. The same pass supplies the next page
  // and the next single-line scroll, including the partially read source row.
  function windowAt(start: TextPosition, footer: RichText, paint?: RichText[]) {
    let next = start;
    let nextLine = start;
    for (let i = 0; i < height; ++i) {
      const from = next;
      const lead = i === 0 ? leadWidth : 0;
      const line = lines[from.line];
      const footerRoom = inner - lead - footer.cellLength;
      const rest = line?.plain.slice(from.offset) ?? "";
      const last =
        i + 1 === height ||
        !line ||
        (from.line + 1 === lines.length &&
          footerRoom >= 0 &&
          cellFit(rest, asCellCol(footerRoom)).length === rest.length);
      const room = last ? Math.max(0, footerRoom) : inner - lead;
      const nextRoom =
        last && ordered(from, start) > 0
          ? inner - leadWidth
          : i === 0 && height > 2
            ? inner
            : room;
      const read = line && takeRow(line, from, room, nextRoom);
      if (read) next = read.next;
      const clipped = !!line && inner === 1 && ordered(from, next) === 0;
      if (clipped) next = pastGrapheme(line!, from);
      if (ordered(nextLine, start) === 0) nextLine = next;
      if (paint) {
        const row = o.background.blankCopy(" ".repeat(inset));
        if (i === 0 && prefix) row.append(prefix);
        if (clipped) row.append("…");
        else if (read) row.append(line!.slice(from.offset, read.end));
        row.padRight(Math.max(0, inset + lead + room - row.cellLength));
        if (last) row.append(footer);
        paint.push(row);
      }
      if (last) break;
    }
    return { nextLine, next };
  }
  const atTop = (pos: TextPosition) => ordered(pos, TEXT_START) === 0;
  const measure = (pos: TextPosition) =>
    windowAt(pos, atTop(pos) ? firstTools : tools);
  // Track and page-up destinations are physical rows of the document, even
  // when a single logical line is a whole paragraph. Each stop comes from
  // the same source-consuming fit that draws a row.
  const starts: TextPosition[] = [];
  for (let at = TEXT_START; at.line < lines.length; ) {
    starts.push(at);
    const next = takeRow(lines[at.line]!, at, inner).next;
    at = ordered(next, at) > 0 ? next : pastGrapheme(lines[at.line]!, at);
  }
  let end = starts[Math.max(0, starts.length - height)]!;
  for (;;) {
    const view = measure(end);
    if (view.next.line >= lines.length || ordered(view.nextLine, end) <= 0)
      break;
    end = view.nextLine;
  }
  const clamp = (p: TextPosition) =>
    ordered(p, end) >= 0
      ? end
      : {
          line: p.line,
          offset: Math.min(p.offset, lines[p.line]!.plain.length),
        };
  const rowOf = (pos: TextPosition): number => {
    let low = 0,
      high = starts.length;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      if (ordered(starts[mid]!, pos) <= 0) low = mid;
      else high = mid;
    }
    return low;
  };
  const { since, speed } = o.scroll;
  const elapsed = since === null ? 0 : Math.max(0, o.tick - since);
  let top = clamp(o.scroll.top);
  for (
    let steps = Math.floor(elapsed / speed);
    steps > 0 && ordered(top, end) < 0;
    --steps
  ) {
    const next = measure(top).nextLine;
    if (ordered(next, top) <= 0) break;
    top = clamp(next);
  }
  const rows: RichText[] = [];
  const view = windowAt(top, toolAt(top), rows);
  const forward = ordered(top, end) < 0 ? clamp(view.next) : null;
  // Find a screenful ending at the current top. A page's last physical row
  // may have read only the prefix that fit beside its toolbar.
  let back: TextPosition | null = null;
  if (!atTop(top)) {
    back = starts[Math.max(0, rowOf(top) - height)]!;
    for (;;) {
      const prior = measure(back);
      if (
        ordered(prior.next, top) >= 0 ||
        ordered(prior.nextLine, back) <= 0 ||
        ordered(prior.nextLine, top) >= 0
      )
        break;
      back = prior.nextLine;
    }
  }
  if (gutterWidth) {
    const gutter = (glyph: string, to: TextPosition | null) =>
      o.button(
        glyph,
        to && { top: to, speed, auto: since !== null },
        "scroll text",
      );
    rows.forEach((row, i) => {
      if (i === 0 && (rows.length > 1 || forward === null))
        row.append(gutter("▲", back));
      else if (i === rows.length - 1) row.append(gutter("▼", forward));
      else {
        const track = rows.length - 2;
        const fraction = track === 1 ? 0.5 : (i - 1) / (track - 1);
        const to =
          fraction === 1 ? end : starts[Math.round(fraction * rowOf(end))]!;
        row.append(gutter("│", atTop(end) ? null : to));
      }
    });
  }
  return {
    rows,
    top,
    nextIn: since === null || !forward ? Infinity : speed - (elapsed % speed),
  };
}
