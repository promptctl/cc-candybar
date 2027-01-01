// [LAW:one-type-per-behavior] Shared stand-in text-panel host for both
// diagnostics and config/plugin-declared `view` segments. Both render through
// `textPanel`, encode rows with the same strip options, and drive scrolling
// and copying through the same bounded viewer primitives.
// [LAW:effects-at-boundaries] Pure: (content, style, geometry, scroll) → rows.

import { RichText, Style, type Palette } from "@promptctl/rich-js";
import {
  VERB_COPY_PANEL,
  VERB_SCROLL_PANEL,
  VERB_SET_STATE,
  type VERB_SCROLL_DIAGNOSTIC,
} from "../click/wire.js";
import {
  encodePanelTarget,
  PANEL_CLOSED,
  PANEL_VIEWING,
  parsePanelTarget,
} from "../config/door.js";
import type { Drawing } from "../config/lanes.js";
import { fragmentsToCells } from "../template-engine/cells.js";
import type { Readings } from "../utils/instant.js";
import { isControlChar } from "./diagnostic-text.js";
import { actionTarget, type DrawnLink } from "./drawn-link.js";
import { frameDeadline } from "./frame-deadline.js";
import { runOf, runOnPalette, type Row } from "./frame.js";
import { STILL } from "./effect.js";
import { styleWithLink } from "./link-style.js";
import { resolvedStyle } from "./rich-theme.js";
import {
  drawStripCells,
  type BuildLineOptions,
  type ColorCompatibility,
} from "./strip.js";
import {
  decodePanelScroll,
  textPanel,
  type PanelMove,
  type PanelScroll,
  type TextPosition,
} from "./text-panel.js";

export interface PanelGeometry {
  // Cells per row: the width of a statusline row, which the bar renders at.
  readonly width: number;
  // The most rows the viewer may draw, toolbar included (viewerRowCap).
  readonly rows: number;
  readonly colorCompatibility: ColorCompatibility;
}

export interface RenderedPanel {
  readonly rows: readonly Row[];
  readonly top: TextPosition;
  readonly nextChange: number;
}

export type ViewerScrollVerb =
  | typeof VERB_SCROLL_DIAGNOSTIC
  | typeof VERB_SCROLL_PANEL;

// [LAW:one-source-of-truth] Panel copy keys live in the same per-frame copy
// table as diagnostic keys without colliding with numeric diagnostic indices.
export const PANEL_COPY_PREFIX = "panel:";
export const panelCopyKey = (segment: string): string =>
  `${PANEL_COPY_PREFIX}${segment}`;

export function viewerOptions(geometry: PanelGeometry): BuildLineOptions {
  return {
    endcaps: "plain",
    separator: "",
    width: geometry.width,
    wrap: true,
    padding: 0,
    colorCompatibility: geometry.colorCompatibility,
  };
}

// A strip's drawn lines, each a row standing in the bar's place.
export const viewerDrawnRows = (
  cells: readonly RichText[],
  opts: BuildLineOptions,
): readonly Row[] =>
  drawStripCells(cells, opts).lines.map((runs) => ({
    kind: "diagnostic",
    runs,
  }));

export function panelText(
  style: Style,
  s: string,
  link?: DrawnLink | null,
): RichText {
  return new RichText(s, {
    end: "",
    style: link ? styleWithLink(style, link) : style,
  });
}

export interface StandInPanelOptions {
  readonly content: readonly RichText[];
  readonly style: Style;
  readonly palette?: Palette;
  readonly leading: RichText;
  readonly scrollVerb: ViewerScrollVerb;
  readonly key: string;
  readonly scroll: PanelScroll;
  readonly sessionId: string;
  readonly geometry: PanelGeometry;
  readonly time: Readings;
  readonly extraControls: (compact: boolean) => readonly RichText[];
}

// [LAW:one-type-per-behavior] The one stand-in `textPanel` invocation for
// diagnostics and authored text panels alike.
export function renderStandInPanel(o: StandInPanelOptions): RenderedPanel {
  const control = (move: PanelMove, says: string) =>
    actionTarget(
      [
        {
          verb: o.scrollVerb,
          args: [
            o.sessionId,
            o.key,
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
  const panel = textPanel(o.content, {
    background: panelText(o.style, ""),
    width: o.geometry.width,
    maxLines: o.geometry.rows,
    scroll: o.scroll,
    tick: o.time.tick,
    leading: o.leading,
    button: (label, to, says) =>
      to
        ? panelText(o.style, label, control(to, says))
        : new RichText(label, {
            end: "",
            style: o.style.add(new Style({ dim: true })),
          }),
    extraControls: o.extraControls,
  });
  const options = viewerOptions(o.geometry);
  const { palette } = o;
  const convert = palette
    ? (
        segment: Parameters<typeof runOf>[0],
        depth: Parameters<typeof runOf>[1],
      ) => runOnPalette(segment, depth, palette)
    : runOf;
  const drawn = panel.rows.map((row) =>
    drawStripCells([row], options, STILL, convert),
  );
  return {
    top: panel.top,
    rows: drawn.flatMap((strip) =>
      strip.lines.map((runs) => ({ kind: "diagnostic" as const, runs })),
    ),
    // [LAW:one-source-of-truth] Combine the auto-scroll cadence with any
    // span-level validity deadlines (e.g. `date ... now`, spinners) drawn in
    // the panel's visible rows.
    nextChange: frameDeadline(
      o.time.at + panel.nextIn,
      ...drawn.map((strip) => strip.nextChange),
    ),
  };
}

// [LAW:dataflow-not-control-flow] Decodes the open text-panel key, segment
// name, optional triggering placement ID, and scroll state from `PANEL_VIEWING`;
// null while closed or invalid.
// [LAW:one-source-of-truth] Uses `parsePanelTarget` (`src/config/door.ts`),
// the same codec enforced by the `PANEL_VIEWING` state gate, and retains the
// canonical `key` so callers never round-trip re-encode it.
export function viewedPanel(raw: string | null): {
  readonly key: string;
  readonly segment: string;
  readonly trigger: string | null;
  readonly scroll: PanelScroll;
} | null {
  const state = decodePanelScroll(raw, (key) => parsePanelTarget(key) !== null);
  const target = state ? parsePanelTarget(state.key) : null;
  return state && target
    ? {
        key: state.key,
        segment: target.segment,
        trigger: target.trigger,
        scroll: state.scroll,
      }
    : null;
}

export interface EvaluatedPanel {
  readonly segment: string;
  readonly content: readonly RichText[];
  readonly style: Style;
  readonly palette: Palette;
  readonly copyText: string;
  readonly nextChange: number;
  readonly pending: readonly string[];
  // Bar context row(s) drawn above the text panel: the triggering segment, or
  // the bar row containing the candybar button when not attached to a segment.
  readonly headerRows: readonly Row[];
  // Soonest clock/span deadline of `headerRows` alone, kept separate so callers
  // omit it if tiny terminals drop `headerRows` to preserve the panel itself.
  readonly headerNextChange: number;
}

// [LAW:one-source-of-truth] Clipboard text neutralizes the same C0/C1 and bidi
// override ranges as `diagnostic-text.ts`, keeping newlines and tabs intact.
function sanitizeCopyText(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    out += ch === "\n" || ch === "\t" || !isControlChar(code) ? ch : " ";
  }
  return out;
}

// [LAW:one-source-of-truth] The soonest span-level validity deadline carried
// by any styled line in the panel (e.g. `date ... now`, spinners), so the draw
// clock and feed scene cache respect panel expirations even for off-screen lines.
function panelSpanDeadline(lines: readonly RichText[]): number {
  let until = Infinity;
  for (const line of lines) {
    until = frameDeadline(until, resolvedStyle(line.style).validity.validUntil);
    for (const span of line.spans) {
      until = frameDeadline(
        until,
        resolvedStyle(span.style).validity.validUntil,
      );
    }
  }
  return until;
}

// [LAW:single-enforcer] `fragmentsToCells` merges `baseStyle` underneath every
// fragment, and `RichText.split("\n")` partitions lines while preserving spans,
// OSC-8 links, and tabs (expanded by `textPanel` at render time). Clipboard
// `copyText` additionally strips bidi/control overrides via `isControlChar`.
export function panelLinesFromFragments(
  fragments: readonly RichText[],
  baseStyle: Style,
): {
  readonly content: readonly RichText[];
  readonly copyText: string;
  readonly validUntil: number;
} | null {
  const cells = fragmentsToCells(fragments, baseStyle);
  const assembled = RichText.fromFragments(cells, { end: "" }).withFormat({
    style: baseStyle,
  });
  const lines = assembled.split("\n");
  if (lines.every((line) => line.plain.trim() === "")) return null;
  while (lines.length > 1 && lines.at(-1)!.plain === "") lines.pop();
  return {
    content: lines,
    copyText: sanitizeCopyText(lines.map((line) => line.plain).join("\n")),
    validUntil: panelSpanDeadline(lines),
  };
}

export function segmentPanel(o: {
  readonly segment: string;
  readonly trigger?: string | null;
  readonly content: readonly RichText[];
  readonly style: Style;
  readonly palette: Palette;
  readonly scroll: PanelScroll;
  readonly sessionId: string;
  readonly by: Drawing["by"];
  readonly geometry: PanelGeometry;
  readonly time: Readings;
}): RenderedPanel {
  const closeLink = actionTarget(
    [
      {
        verb: VERB_SET_STATE,
        args: [o.sessionId, PANEL_VIEWING, PANEL_CLOSED],
      },
    ],
    "close panel",
  );
  const copyLink = actionTarget(
    [{ verb: VERB_COPY_PANEL, args: [o.sessionId, o.by, o.segment] }],
    `copy ${o.segment}`,
  );
  return renderStandInPanel({
    content: o.content,
    style: o.style,
    palette: o.palette,
    leading: panelText(o.style, "")
      .append(panelText(o.style, "✕", closeLink))
      .append("  "),
    scrollVerb: VERB_SCROLL_PANEL,
    key: encodePanelTarget(o.segment, o.trigger),
    scroll: o.scroll,
    sessionId: o.sessionId,
    geometry: o.geometry,
    time: o.time,
    extraControls: (compact) => [
      panelText(o.style, compact ? "⧉" : "⧉ copy", copyLink),
    ],
  });
}
