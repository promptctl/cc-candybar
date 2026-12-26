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
// Paging is relative to the last line or track move. Adding and removing a
// page traverses the same fitted windows, including partial toolbar rows.
export interface PanelLocation {
  readonly anchor: TextPosition;
  readonly pages: number;
}
export const atText = (anchor: TextPosition): PanelLocation => ({
  anchor,
  pages: 0,
});

export interface PanelScroll extends PanelLocation {
  readonly speed: ScrollSpeed;
  // Monotonic seconds at the control click. Null means manual scrolling.
  readonly since: number | null;
}

export const MANUAL_SCROLL: PanelScroll = {
  ...atText(TEXT_START),
  speed: 1,
  since: null,
};

// [LAW:one-source-of-truth] One scroll-state codec for every text-panel viewer
// (diagnostics and authored/plugin text panels alike). Opening writes the bare
// key; scrolling appends position and clock; reopening starts fresh.
export function encodePanelScroll(key: string, scroll: PanelScroll): string {
  return [
    key,
    scroll.anchor.line,
    scroll.anchor.offset,
    scroll.pages,
    scroll.speed,
    scroll.since ?? "off",
  ].join(":");
}

const PANEL_SCROLL_SUFFIX = /:(\d+):(\d+):(-?\d+):([12]):(off|\d+(?:\.\d+)?)$/u;

export function decodePanelScroll(
  raw: string | null,
  validKey: (key: string) => boolean = (key) => key.length > 0,
): { key: string; scroll: PanelScroll } | null {
  if (!raw) return null;
  const suffix = PANEL_SCROLL_SUFFIX.exec(raw);
  if (!suffix) {
    return validKey(raw) ? { key: raw, scroll: MANUAL_SCROLL } : null;
  }
  const key = raw.slice(0, suffix.index);
  if (!validKey(key)) return null;
  const [, line, offset, pages, speed, since] = suffix;
  const top = { line: Number(line), offset: Number(offset) };
  if (
    !Number.isSafeInteger(top.line) ||
    !Number.isSafeInteger(top.offset) ||
    !Number.isSafeInteger(Number(pages)) ||
    (since !== "off" && !Number.isFinite(Number(since)))
  )
    return null;
  return {
    key,
    scroll: {
      anchor: top,
      pages: Number(pages),
      speed: speed === "2" ? 2 : 1,
      since: since === "off" ? null : Number(since),
    },
  };
}

export interface PanelMove extends PanelLocation {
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
  readonly extraControls: (compact: boolean) => readonly RichText[];
  readonly background: RichText;
  readonly leading: RichText;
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
  function make(compact: boolean): RichText[] {
    const controls: RichText[] = [];
    if (ordered(top, TEXT_START) !== 0)
      controls.push(
        o.button(
          compact ? "⤒" : "return to top",
          { ...atText(TEXT_START), speed, auto },
          "return to top",
        ),
      );
    const box = auto ? "☑" : "☐";
    controls.push(
      o.button(
        compact ? box : box + " auto-scroll",
        { ...atText(top), speed, auto: !auto },
        "toggle auto-scroll",
      ),
    );
    controls.push(
      o.button(
        compact ? String(speed) : speed === 1 ? "normal" : "slow",
        { ...atText(top), speed: speed === 1 ? 2 : 1, auto },
        "change auto-scroll speed",
      ),
    );
    controls.push(...o.extraControls(compact));
    return controls;
  }
  const full = make(false)
    .reduce(
      (row, c) => row.append(" ").append(c),
      o.background.blankCopy().toBuilder(),
    )
    .finish();
  if (full.cellLength <= width) return full;
  const compact = make(true);
  // Keep controls whole. Prefer the checkbox and the host's last action
  // (copy in diagnostics) when even the compact toolbar cannot fit.
  const checkbox = ordered(top, TEXT_START) === 0 ? 0 : 1;
  const priority = new Set([compact[checkbox]!, compact.at(-1)!, ...compact]);
  const kept = new Set<RichText>();
  let room = width;
  for (const c of priority) {
    if (c.cellLength <= room) {
      kept.add(c);
      room -= c.cellLength;
    }
  }
  return compact
    .filter((c) => kept.has(c))
    .reduce((row, c) => row.append(c), o.background.blankCopy().toBuilder())
    .finish();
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
    .copy()
    .truncate(Math.max(0, inner - (height === 1 ? 1 : 0)), { marker: "" });
  const toolAt = (top: TextPosition) => {
    // Even a one-row panel needs room to make progress through its text.
    const rest = lines[top.line]?.plain.slice(top.offset) ?? "";
    const glyphWidth = rest && !cellFit(rest, asCellCol(1)).length ? 2 : 1;
    const reserve =
      height === 1
        ? prefix.cellLength + glyphWidth
        : height === 2 && inner - prefix.cellLength < 2
          ? Math.min(inner, 2)
          : 0;
    return toolbar(o, top, Math.max(0, inner - reserve));
  };
  const firstTools = toolAt(TEXT_START);
  const tools = toolAt({ line: 1, offset: 0 });
  // Reserve room before taking text. The same pass supplies the next page
  // and the next single-line scroll, including the partially read source row.
  function windowAt(start: TextPosition, footer: RichText, paint?: RichText[]) {
    let next = start;
    let nextLine = start;
    for (let i = 0; i < height; ++i) {
      const from = next;
      const lead = i === 0 ? prefix.cellLength : 0;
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
          ? inner - prefix.cellLength
          : i === 0 && height > 2
            ? inner
            : room;
      const read = line && takeRow(line, from, room, nextRoom);
      if (read) next = read.next;
      const clipped =
        !!line &&
        room === 1 &&
        (inner === 1 || height === 1) &&
        ordered(from, next) === 0;
      if (clipped) next = pastGrapheme(line!, from);
      if (ordered(nextLine, start) === 0) nextLine = next;
      if (paint) {
        let row = o.background.blankCopy(" ".repeat(inset));
        if (i === 0) row = row.append(prefix);
        if (clipped) row = row.append("…");
        else if (read) row = row.append(line!.slice(from.offset, read.end));
        row = row.padRight(Math.max(0, inset + lead + room - row.cellLength));
        if (last) row = row.append(footer);
        paint.push(row);
      }
      if (last) break;
    }
    return { nextLine, next };
  }
  const atTop = (pos: TextPosition) => ordered(pos, TEXT_START) === 0;
  const measure = (pos: TextPosition) =>
    windowAt(pos, height === 1 ? toolAt(pos) : atTop(pos) ? firstTools : tools);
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
  function backFrom(pos: TextPosition): TextPosition {
    let back = starts[Math.max(0, rowOf(pos) - height)]!;
    for (;;) {
      const prior = measure(back);
      if (
        ordered(prior.next, pos) >= 0 ||
        ordered(prior.nextLine, back) <= 0 ||
        ordered(prior.nextLine, pos) >= 0
      )
        return back;
      back = prior.nextLine;
    }
  }
  // The same diagnostic may have new text since its link was drawn.
  const anchor = clamp(o.scroll.anchor);
  let offset = 0;
  if (anchor.offset) {
    for (const cluster of graphemes(lines[anchor.line]!.plain)) {
      if (offset + cluster.length > anchor.offset) break;
      offset += cluster.length;
      if (offset === anchor.offset) break;
    }
  }
  let top = { line: anchor.line, offset };
  const origin = top;
  const direction = Math.sign(o.scroll.pages);
  let pages = 0;
  while (pages !== o.scroll.pages) {
    const page = direction > 0 ? clamp(measure(top).next) : backFrom(top);
    if (!ordered(page, top)) break;
    top = page;
    pages += direction;
  }
  const beforeAuto = top;
  for (
    let steps = Math.floor(elapsed / speed);
    steps > 0 && ordered(top, end) < 0;
    --steps
  ) {
    const next = measure(top).nextLine;
    if (ordered(next, top) <= 0) break;
    top = clamp(next);
  }
  const pageBase =
    ordered(beforeAuto, top) === 0 ? { anchor: origin, pages } : atText(top);
  const relativePage = (by: number): PanelLocation => ({
    anchor: pageBase.anchor,
    pages: pageBase.pages + by,
  });
  const rows: RichText[] = [];
  windowAt(top, toolAt(top), rows);
  const forward = ordered(top, end) < 0 ? relativePage(1) : null;
  const back = atTop(top) ? null : relativePage(-1);
  if (gutterWidth) {
    const gutter = (glyph: string, to: PanelLocation | null) =>
      o.button(
        glyph,
        to && { ...to, speed, auto: since !== null },
        "scroll text",
      );
    rows.forEach((row, i) => {
      if (i === 0 && (rows.length > 1 || forward === null))
        rows[i] = row.append(gutter("▲", back));
      else if (i === rows.length - 1)
        rows[i] = row.append(gutter("▼", forward));
      else {
        const track = rows.length - 2;
        const fraction = track === 1 ? 0.5 : (i - 1) / (track - 1);
        const to =
          fraction === 1 ? end : starts[Math.round(fraction * rowOf(end))]!;
        rows[i] = row.append(gutter("│", atTop(end) ? null : atText(to)));
      }
    });
  }
  return {
    rows,
    top,
    nextIn: since === null || !forward ? Infinity : speed - (elapsed % speed),
  };
}
