// The render's diagnostics: every error, warning, notice and question a bar
// owes its reader, as one list of messages, worst first. The bar shows the
// list as one small indicator beside the settings door (the door's own
// template reads the projection below); a click opens the viewer, which takes
// the body's place and shows one message in full.
//
// The text panel fits the viewer's text and controls to the surface. Its
// styled rows and the handoff line use the same colour and link encoder
// as the rest of the bar.
// [LAW:effects-at-boundaries] Pure: (messages, geometry, viewing) → rows.

import { digestOf } from "../utils/plain.js";

import { RichText, Style, asCellCol, chopCells } from "@promptctl/rich-js";
import {
  VERB_COPY_DIAGNOSTIC,
  VERB_SCROLL_DIAGNOSTIC,
  VERB_SET_STATE,
} from "../click/wire.js";
import type { About } from "../config/about.js";
import { DIAGNOSTICS_CLOSED, DIAGNOSTICS_VIEWING } from "../config/door.js";
import { RENDERER_GLYPH, type Drawing } from "../config/lanes.js";
import {
  MANUAL_SCROLL,
  textPanel,
  type PanelScroll,
  type PanelMove,
  type TextPosition,
} from "./text-panel.js";
import type { Readings } from "../utils/instant.js";
import { sanitizeText } from "./diagnostic-text.js";
import {
  DIAGNOSTIC_ERROR_COLORS,
  DIAGNOSTIC_INFO_COLORS,
  DIAGNOSTIC_UNCLASSIFIED_COLORS,
  DIAGNOSTIC_WARNING_COLORS,
  type DiagnosticColors,
} from "./diagnostic-style.js";
import type { Row } from "./frame.js";
import {
  actionTarget,
  type DrawnAction,
  type DrawnLink,
} from "./drawn-link.js";
import { styleWithLink } from "./link-style.js";
import {
  barSeams,
  drawStripCells,
  WIDEST_GLYPH_COLS,
  type BuildLineOptions,
  type ColorCompatibility,
} from "./strip.js";

// [LAW:types-are-the-program] The four things a reader is told: something
// is broken (red), something wants attention because it is going wrong
// (amber), something was said at a severity this daemon cannot tell (purple),
// or there is something to know with nothing wrong (blue). Each level is one
// row: its rank (lower is worse), the glyph the door's indicator wears for
// it, and the colours of every message at it. The indicator wears the worst
// level in the list. A message of no known severity ranks under a warning,
// since nothing says it is going wrong, and over information, since nothing
// says it is not.
// [LAW:dataflow-not-control-flow] A level picks a row; nothing branches on it.
// [LAW:one-type-per-behavior] A fifth level is one more row.
// `ℹ` and `⚠` are East Asian Width N, so a terminal that draws ambiguous
// characters wide still draws them one cell, as rich-js counts them; both
// are text by default. `❓` is Width W, two cells everywhere.
export const DIAGNOSTIC_LEVELS = {
  error: { rank: 0, glyph: "⚠", colors: DIAGNOSTIC_ERROR_COLORS },
  warning: { rank: 1, glyph: "⚠", colors: DIAGNOSTIC_WARNING_COLORS },
  unclassified: {
    rank: 2,
    glyph: "❓",
    colors: DIAGNOSTIC_UNCLASSIFIED_COLORS,
  },
  info: { rank: 3, glyph: "ℹ", colors: DIAGNOSTIC_INFO_COLORS },
} as const satisfies Record<
  string,
  { rank: number; glyph: string; colors: DiagnosticColors }
>;
export type DiagnosticLevel = keyof typeof DIAGNOSTIC_LEVELS;

// [LAW:one-type-per-behavior] Errors, warnings, notices and questions are one
// shape: rows of words under a severity. What differs is data — the level it
// counts as, and the glyph that leads the message.
// [LAW:one-source-of-truth] A message's colours are its level's, read from
// the level's row, so no severity can wear another level's colours.
export interface DiagnosticSeverity {
  readonly level: DiagnosticLevel;
  readonly glyph: string;
}
// A plain message leads with its level's own glyph.
export const plainSeverity = (level: DiagnosticLevel): DiagnosticSeverity => ({
  level,
  glyph: DIAGNOSTIC_LEVELS[level].glyph,
});
// A repository's config waiting on the user's answer before anything in it
// runs: the state it reports is the safe one, so it is a question, not a
// warning, and its glyph is a lock.
export const APPROVAL_SEVERITY: DiagnosticSeverity = {
  level: "info",
  glyph: "🔒",
};
// The statusline handing the bar off to the tmux pane that draws it
// (src/renderer/lane-handoff.ts): it says where the bar is drawn for as long
// as the pane is followed, and its glyph is the renderer setting's own.
export const HANDOFF_SEVERITY: DiagnosticSeverity = {
  level: "info",
  glyph: RENDERER_GLYPH,
};

// The colours a message at `severity` is drawn in.
const colorsOf = (severity: DiagnosticSeverity): DiagnosticColors =>
  DIAGNOSTIC_LEVELS[severity.level].colors;

// [LAW:parse-dont-validate] A run of words sharing one click, or none: a plain
// message's first line copies what ⧉ copies and its other lines carry no
// click, while a repository question's answers each carry their own. A copy click names its message by key, never by the text
// it copies, so a frame's bytes do not grow with that text. The text
// is sanitized at construction — `diagnosticSpan` is the only constructor — so
// every span the viewer meets is already safe to emit, whatever produced it.
export interface DiagnosticSpan {
  readonly text: string;
  readonly link: DrawnLink | null;
}
export function diagnosticSpan(
  text: string,
  link: DrawnLink | null,
): DiagnosticSpan {
  return { text: sanitizeText(text), link };
}
export type DiagnosticLine = readonly [DiagnosticSpan, ...DiagnosticSpan[]];

// One message: its severity, what it is about, its verbatim text, what ⧉
// copies (the text, or a prompt that fixes what the text reports), and the
// lines the viewer shows. Non-empty by construction — a
// message with no visible line is no message.
export interface DiagnosticMessage {
  readonly severity: DiagnosticSeverity;
  readonly about: About;
  readonly message: string;
  readonly copy: string;
  readonly lines: readonly [DiagnosticLine, ...DiagnosticLine[]];
}

// What a line drawn in a message's colours reads: its severity and its lines.
// The handoff line is one, never listed, so it copies nothing by key.
export type ChannelMessage = Pick<DiagnosticMessage, "severity" | "lines">;

// [LAW:types-are-the-program] Every message one draw owes its reader, in the
// order the viewer pages them: worst level first, stamped so by its one
// constructor, so the first message is of the level the list counts as.
// Empty is "nothing to show".
declare const worstFirst: unique symbol;
type ListedMessage = DiagnosticMessage & { readonly stop: number };
export type DiagnosticList = readonly ListedMessage[] & {
  readonly [worstFirst]: true;
};

// A message's text and what it is about (see DiagnosticMessage).
export interface SourcedText {
  readonly about: About;
  readonly text: string;
  readonly copy: string;
}

// A plain text and the level it is said at.
export interface LeveledText extends SourcedText {
  readonly level: DiagnosticLevel;
}

// [LAW:parse-dont-validate] The one place a draw's diagnostics become a list,
// worst level first, each level in the order its producers gave it. The
// plain texts each carry their level, the notices and questions are already
// shaped (their lines carry per-word clicks): that split says who builds the
// lines, not what level they are. A text with nothing visible in it — empty,
// whitespace, control characters — is no message, decided here.
export function collectDiagnostics(
  sessionId: string,
  // The renderer drawing the list: a copy click names it, so the daemon
  // reads the list that surface shows.
  by: Drawing["by"],
  plainTexts: readonly LeveledText[],
  shaped: readonly DiagnosticMessage[],
): DiagnosticList {
  const plain = new Set<DiagnosticMessage>();
  const plainOf = (text: LeveledText): DiagnosticMessage[] => {
    const made = plainMessage(text, plainSeverity(text.level));
    for (const m of made) plain.add(m);
    return made;
  };
  // [LAW:one-source-of-truth] Order derives from level, never from which
  // argument a message came in through, so the indicator's click (the first
  // message) opens a message of the level the indicator wears. The sort is
  // stable, keeping producer order within a level.
  const list = [...plainTexts.flatMap(plainOf), ...shaped].sort(
    (a, b) => rankOf(a) - rankOf(b),
  );
  // A message's key depends on the whole list (which occurrence it is), so
  // its first line's click is minted once the list stands.
  const seen = new Map<number, number>();
  const minted: readonly ListedMessage[] = list.map(
    (message, i): ListedMessage => {
      const id = identityOf(message);
      const occurrence = seen.get(id) ?? 0;
      seen.set(id, occurrence + 1);
      const stop = id * OCCURRENCES + Math.min(occurrence, OCCURRENCES - 1);
      if (!plain.has(message)) return { ...message, stop };
      return {
        ...message,
        stop,
        lines: [
          [
            diagnosticSpan(
              message.lines[0][0].text,
              copyLink(sessionId, by, messageKey(stop), i + 1),
            ),
          ],
          ...message.lines.slice(1),
        ],
      };
    },
  );
  // [LAW:parse-dont-validate] The stamp: the list was just sorted worst first.
  return minted as DiagnosticList;
}

// A plain message: every visible line one span with no click (its first
// gains the copy click once the list stands). Blank lines are dropped; a
// message with no visible line is none.
function plainMessage(
  { about, text: message, copy }: SourcedText,
  severity: DiagnosticSeverity,
): DiagnosticMessage[] {
  const [first, ...rest] = message
    .split(/\r\n|\r|\n/)
    .map((line) => diagnosticSpan(line, null))
    .filter((span) => span.text !== "")
    .map((span): DiagnosticLine => [span]);
  return first === undefined
    ? []
    : [{ severity, about, message, copy, lines: [first, ...rest] }];
}

// [LAW:one-source-of-truth] The key a copy click names each message by: the
// key the viewer opens it at, so one identity names a message for both.
export function diagnosticCopies(
  list: DiagnosticList,
): ReadonlyMap<string, string> {
  return new Map(
    list.map((message) => [messageKey(message.stop), message.copy]),
  );
}

// [LAW:single-enforcer] The one click that copies a message, for ⧉ and its
// first line alike: the daemon reads what it copies from the frame renderer
// `by` last delivered for the session when the click runs.
function copyLink(
  sessionId: string,
  by: Drawing["by"],
  key: string,
  position: number,
): DrawnAction {
  return actionTarget(
    [{ verb: VERB_COPY_DIAGNOSTIC, args: [sessionId, by, key] }],
    `copy diagnostic ${position}`,
  );
}

const rankOf = (message: DiagnosticMessage): number =>
  DIAGNOSTIC_LEVELS[message.severity.level].rank;

// The level the list counts as: its first message's, the worst, since the
// list runs worst first; none when empty.
export function worstLevel(list: DiagnosticList): DiagnosticLevel | null {
  return list[0]?.severity.level ?? null;
}

// [LAW:one-source-of-truth] Which message the viewer shows is stored as the
// message's identity, never as a position: a list that shifts under an open
// viewer would otherwise show another message under the same position, and
// one that shrank and grew again would reopen it. The identity is the
// severity and what the message is about, digested, and which of
// the list's messages of that identity it is, so two alike are two stops. The
// message key stays independent of its scroll position and of the surface
// whose delivered copy is looked up by that key.
const IDENTITY_BITS = 32;
const OCCURRENCES = 256;
function identityOf(message: DiagnosticMessage): number {
  const digest = digestOf([
    message.severity.level,
    message.severity.glyph,
    message.about,
  ]);
  return (
    Number.parseInt(digest.slice(0, IDENTITY_BITS / 4 + 1), 16) %
    2 ** IDENTITY_BITS
  );
}

const messageKey = (stop: number) => String(stop + 1);

export function viewerKey(list: DiagnosticList, at: number): string {
  return messageKey(list[at]!.stop);
}

export interface ViewerPosition {
  readonly index: number;
  readonly scroll: PanelScroll;
}

// The generic open/close action writes a single numeric key. A scroll click
// writes this same key with its position and clock; reopening starts fresh.
export function scrollKey(key: string, scroll: PanelScroll): string {
  return [
    key,
    scroll.anchor.line,
    scroll.anchor.offset,
    scroll.pages,
    scroll.speed,
    scroll.since ?? "off",
  ].join(":");
}

export function scrollOf(
  raw: string | null,
): { key: string; scroll: PanelScroll } | null {
  const match =
    /^([1-9]\d*)(?::(\d+):(\d+):(-?\d+):([12]):(off|\d+(?:\.\d+)?))?$/u.exec(
      raw ?? "",
    );
  if (!match) return null;
  const [, key, line, offset, pages, speed, since] = match;
  if (!Number.isSafeInteger(Number(key))) return null;
  if (line === undefined) return { key: key!, scroll: MANUAL_SCROLL };
  const top = { line: Number(line), offset: Number(offset) };
  if (
    !Number.isSafeInteger(top.line) ||
    !Number.isSafeInteger(top.offset) ||
    !Number.isSafeInteger(Number(pages)) ||
    (since !== "off" && !Number.isFinite(Number(since)))
  )
    return null;
  return {
    key: key!,
    scroll: {
      anchor: top,
      pages: Number(pages),
      speed: speed === "2" ? 2 : 1,
      since: since === "off" ? null : Number(since),
    },
  };
}

// [LAW:one-source-of-truth] What the door's indicator reads (the `diagnostics`
// draw projection): its label — the worst level's glyph and the count of every
// message, since the count is the viewer's [i/N] — empty when there is nothing
// to show, that level's colours, and the key of the message its click opens:
// the first, which is of that level. The count is capped so the indicator
// never grows past five cells. An empty list draws no label, and its colours
// are the info row's: nothing is wrong.
export const INDICATOR_CAP = 9;
export interface DiagnosticsProjection {
  readonly label: string;
  readonly fg: string;
  readonly bg: string;
  readonly open: string;
}
export function diagnosticsProjection(
  list: DiagnosticList,
): DiagnosticsProjection {
  const level = worstLevel(list);
  const n = list.length;
  const { glyph, colors } = DIAGNOSTIC_LEVELS[level ?? "info"];
  return {
    label:
      level === null
        ? ""
        : `${glyph} ${n > INDICATOR_CAP ? `${INDICATOR_CAP}+` : n}`,
    fg: colors.fg,
    bg: colors.bg,
    open: list.length === 0 ? DIAGNOSTICS_CLOSED : viewerKey(list, 0),
  };
}

// [LAW:dataflow-not-control-flow] Where the stored key `raw` stands in this
// draw's list; none while closed, and none once its message is no longer in
// the list — the viewer closes rather than show another message in its place.
export function viewedIndex(
  raw: string | null,
  list: DiagnosticList,
): ViewerPosition | null {
  const state = scrollOf(raw);
  if (!state) return null;
  const index = list.findIndex(
    (message) => messageKey(message.stop) === state.key,
  );
  return index < 0 ? null : { index: index + 1, scroll: state.scroll };
}

// [LAW:one-source-of-truth] The viewer's ceiling: a bar that eats the screen
// is its own failure, so the viewer is at most this many rows and at most
// the client's reported rows. Rows absent (an older client, or no
// TTY on stderr) reads as "no client ceiling", not as a guess.
export const MAX_VIEWER_ROWS = 20;
export function viewerRowCap(termRows: number | undefined): number {
  return Math.min(MAX_VIEWER_ROWS, termRows ?? MAX_VIEWER_ROWS);
}

export interface DiagnosticGeometry {
  // Usable cells per row — the same post-reserve width the bar renders at.
  readonly width: number;
  // The most rows the viewer may draw, toolbar included (viewerRowCap).
  readonly rows: number;
  readonly colorCompatibility: ColorCompatibility;
}

// The host owns diagnostic identity, links and severity; scrolling and the
// space reserved for the gutter and toolbar belong to the text panel.
export function diagnosticPanel(
  list: DiagnosticList,
  at: ViewerPosition,
  sessionId: string,
  by: Drawing["by"],
  geometry: DiagnosticGeometry,
  time: Readings,
): { rows: readonly Row[]; top: TextPosition; nextChange: number } {
  const { index, scroll } = at;
  const shown = list[index - 1]!;
  const key = viewerKey(list, index - 1);
  const colors = colorsOf(shown.severity);
  const style = new Style({ bgcolor: colors.bg, color: colors.fg });
  const text = (s: string, link?: DrawnLink | null) =>
    new RichText(s, {
      end: "",
      style: link ? styleWithLink(style, link) : style,
    });
  const control = (move: PanelMove, says: string) =>
    actionTarget(
      [
        {
          verb: VERB_SCROLL_DIAGNOSTIC,
          args: [
            sessionId,
            key,
            String(move.anchor.line),
            String(move.anchor.offset),
            String(move.pages),
            String(move.speed),
            move.auto ? "on" : "off",
          ],
        },
      ],
      says,
    );
  const content = shown.lines.map((line) => {
    const row = text("").toBuilder();
    line.forEach((span, j) => {
      if (j) row.append(" ");
      row.append(text(span.text, span.link));
    });
    return row.finish();
  });
  const panel = textPanel(content, {
    background: text(""),
    width: geometry.width,
    maxLines: geometry.rows,
    scroll,
    tick: time.tick,
    leading: text("")
      .append(text("✕", viewerLink(sessionId, DIAGNOSTICS_CLOSED)))
      .append(" " + shown.severity.glyph + " "),
    button: (label, to, says) =>
      to
        ? text(label, control(to, says))
        : new RichText(label, {
            end: "",
            style: style.add(new Style({ dim: true })),
          }),
    extraControls: (compact) => {
      const buttons: RichText[] = [];
      if (index > 1)
        buttons.push(
          text(
            "‹",
            viewerLink(
              sessionId,
              viewerKey(list, index - 2),
              `show diagnostic ${index - 1} of ${list.length}`,
            ),
          ),
        );
      buttons.push(text(`[${index}/${list.length}]`));
      if (index < list.length)
        buttons.push(
          text(
            "›",
            viewerLink(
              sessionId,
              viewerKey(list, index),
              `show diagnostic ${index + 1} of ${list.length}`,
            ),
          ),
        );
      buttons.push(
        text(compact ? "⧉" : "⧉ copy", copyLink(sessionId, by, key, index)),
      );
      return buttons;
    },
  });
  const options = viewerOptions(geometry);
  return {
    top: panel.top,
    rows: panel.rows.flatMap((row) => drawnRows([row], options)),
    nextChange: time.at + panel.nextIn,
  };
}

// [LAW:single-enforcer] The statusline's handoff line (src/renderer/lane-handoff.ts)
// with the indicator after it: the bar it hands off carries the indicator
// beside its door, and the statusline is what a person reads when that bar is
// somewhere they are not looking. The indicator is the door's own — the same
// projection, the same colours, its click opening the same viewer, which the
// statusline then draws in the handoff line's place.
export function handoffRows(
  handoff: ChannelMessage,
  list: DiagnosticList,
  sessionId: string,
  geometry: DiagnosticGeometry,
): readonly Row[] {
  const { label, fg, bg, open } = diagnosticsProjection(list);
  const indicator =
    label === ""
      ? []
      : [
          cell(
            label,
            styleWithLink(
              new Style({ bgcolor: bg, color: fg }),
              viewerLink(sessionId, open),
            ),
          ),
        ];
  return channelRows(handoff, viewerOptions(geometry), indicator);
}

// The click that shows the message whose key is `key`, or closes the viewer.
function viewerLink(
  sessionId: string,
  key: string,
  says?: string,
): DrawnAction {
  return actionTarget(
    [{ verb: VERB_SET_STATE, args: [sessionId, DIAGNOSTICS_VIEWING, key] }],
    says,
  );
}

// The viewer's own fixed shape: a plain joiner with NO separator (each word
// cell carries its own trailing space so the band's background is continuous —
// the joiner's separator would render unstyled), no intra-cell padding, and
// wrapping always on: a message exists to be read, so the bar's `autoWrap`
// policy does not reach it. Width and colour depth are the render's own.
function viewerOptions(geometry: DiagnosticGeometry): BuildLineOptions {
  return {
    endcaps: "plain",
    separator: "",
    width: geometry.width,
    wrap: true,
    padding: 0,
    colorCompatibility: geometry.colorCompatibility,
  };
}

const cell = (word: string, style: Style): RichText =>
  new RichText(`${word} `, { style, end: "", overflow: "ignore" });

// A strip's drawn lines, each a row of the viewer.
const drawnRows = (
  cells: readonly RichText[],
  opts: BuildLineOptions,
): readonly Row[] =>
  drawStripCells(cells, barSeams(cells), opts).lines.map((runs) => ({
    kind: "diagnostic",
    runs,
  }));

// Continuation lines (a validator emits one issue per line) indent under the
// glyph; wrapped continuations of a single line start at column 0, which is
// how the eye tells "next issue" from "same issue, next row".
const ISSUE_INDENT = " ";

// One message → its wrapped rows, `trailing` after its first line's words.
// Every word is a cell carrying its span's click, if any; a word wider than a row is folded at cell boundaries (rich-js
// chopCells, the same cell algebra FlexStrip packs by) so nothing overflows
// the width — a long path breaks across rows rather than past the edge. Whole
// words stay whole.
function channelRows(
  message: ChannelMessage,
  opts: BuildLineOptions,
  trailing: readonly RichText[],
): readonly Row[] {
  const colors = colorsOf(message.severity);
  const base = new Style({ bgcolor: colors.bg, color: colors.fg });
  const styled = (link: DrawnLink | null): Style =>
    link === null ? base : styleWithLink(base, link);
  // A cell plus its trailing space must fit one row, so words fold at width−1
  // — never below the widest glyph (2 cells): a fold narrower than one glyph
  // is not a fold, and a 1–2 cell terminal simply cannot hold one.
  const fold = asCellCol(Math.max(WIDEST_GLYPH_COLS, opts.width - 1));
  return message.lines.flatMap((line, i) => {
    const prefix = cell(i === 0 ? message.severity.glyph : ISSUE_INDENT, base);
    const cells = line.flatMap((span) =>
      span.text
        .split(" ")
        .flatMap((w) => chopCells(w, fold))
        .map((w) => cell(w, styled(span.link))),
    );
    const after = i === 0 ? trailing : [];
    return drawnRows([prefix, ...cells, ...after], opts);
  });
}
