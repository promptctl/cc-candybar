import {
  needsCurrentColor,
  pictureOf,
  runColors,
  type PanelRun,
} from "../render/picture.js";
import { cellLen, graphemes } from "@promptctl/rich-js";
import type { PanelPaint } from "../bar-window/page-engine.js";

import { colorStops } from "./motion-ink.js";
import { measureBar, type Unmeasured } from "./geometry.js";

// [LAW:effects-at-boundaries] Keep the authored chroma until the browser
// maps it to the display. A terminal's truecolor hex would clip it to sRGB.
export function motionContext(canvas: HTMLCanvasElement) {
  return (
    canvas.getContext("2d", { colorSpace: "display-p3" }) ??
    canvas.getContext("2d")
  );
}

export function ramp(...stops: Parameters<typeof colorStops>) {
  const colors = colorStops(...stops);
  return (gradient: CanvasGradient) => {
    for (const [at, color] of colors) gradient.addColorStop(at, color);
    return gradient;
  };
}

const nativeEmoji = /[\p{Emoji_Presentation}\uFE0F\u20E3]/u;

function isEmojiGlyph(text: string): boolean {
  return nativeEmoji.test(text) && !text.includes("\uFE0E");
}

// Leave multi-code-point emoji to the font rasterizer. Clipping a single
// foreground paint to the entire glyph would flatten its original colors.
export function glyphs(value: string) {
  // [LAW:one-source-of-truth] The glyph slots and cell positions use Rich's
  // boundaries, even when a WebKit build has older Unicode data.
  let offset = 0;
  return graphemes(value).map((text) => {
    const glyph = { text, offset, emoji: isEmojiGlyph(text) };
    offset += text.length;
    return glyph;
  });
}

export type CanvasDocument = Document & {
  getCSSCanvasContext?(
    type: "2d",
    name: string,
    width: number,
    height: number,
  ): CanvasRenderingContext2D | null;
};

interface PlacedRun {
  readonly top: number;
  readonly bottom: number;
  readonly until: number;
  readonly run: PanelRun;
  readonly foreground: string;
}
interface PlacedRow {
  text: string;
  columns: Map<number, number>;
  scratchColumns: Map<number, number>;
  readonly edges: number[];
  readonly slots: readonly GlyphSlot[];
  readonly scratchText: string[];
  readonly scratchEmoji: boolean[];
  readonly runs: readonly PlacedRun[];
  readonly top: number;
  readonly bottom: number;
}

interface GlyphSlot {
  readonly node: Text;
  readonly element: HTMLElement;
  readonly original: string;
  readonly until: number;
  readonly emoji: boolean;
}

// A changed glyph in these Unicode blocks can change the visual order of its
// neighbours. Let WebKit lay that line out again before retaining coordinates.
// The block ranges are deliberately conservative for historical RTL scripts.
const mayReorder =
  /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}\p{Bidi_Control}]/u;

// [LAW:one-source-of-truth] Glyph effects preserve terminal columns. UTF-16
// offsets can change when one wide glyph is replaced by two ASCII glyphs.
// [LAW:effects-at-boundaries] Reuse row-local scratch only inside this installed scene; swap the column map after validation so a rejected paint keeps its current geometry.
function textMatches(rowText: string, runs: readonly PanelRun[]): boolean {
  let offset = 0;
  for (const run of runs) {
    if (!rowText.startsWith(run.text, offset)) return false;
    offset += run.text.length;
  }
  return offset === rowText.length;
}

function joinRunText(runs: readonly PanelRun[]): string {
  let text = "";
  for (const run of runs) text += run.text;
  return text;
}

function updateText(row: PlacedRow, text: string): boolean {
  if (mayReorder.test(text)) return false;
  const columns = row.scratchColumns;
  columns.clear();
  columns.set(0, 0);
  const slotText = row.scratchText;
  const slotEmoji = row.scratchEmoji;
  slotText.fill("");
  slotEmoji.fill(false);
  let column = 0,
    index = 0,
    runIndex = 0,
    offset = 0;
  for (const segment of graphemes(text)) {
    const emoji = isEmojiGlyph(segment);
    while (index < row.slots.length && row.slots[index]!.until <= column)
      index++;
    const slot = row.slots[index];
    if (!slot) return false;
    if (slotText[index] && slotEmoji[index] !== emoji) return false;
    slotText[index] += segment;
    slotEmoji[index] = emoji;
    while (row.runs[runIndex] && row.runs[runIndex]!.until <= column)
      runIndex++;
    column += cellLen(segment);
    // A wide glyph spanning two separate DOM runs cannot keep both their
    // backgrounds and the font's native advance. Reconcile their new runs.
    const run = row.runs[runIndex];
    if (!run || column > run.until) return false;
    offset += segment.length;
    columns.set(offset, column);
  }
  if (column !== row.edges.length - 1) return false;
  for (let i = 0; i < row.slots.length; i++) {
    const slot = row.slots[i]!;
    const nextText = slotText[i]!,
      nextEmoji = slotEmoji[i]!;
    if (slot.node.data === nextText) continue;
    slot.node.data = nextText;
    if (slot.element.classList.contains("paint-emoji") !== nextEmoji)
      slot.element.classList.toggle("paint-emoji", nextEmoji);
  }
  row.text = text;
  row.scratchColumns = row.columns;
  row.columns = columns;
  return true;
}

// [LAW:no-silent-failure] Each refusal names the row and the disagreement,
// so the host's warning says why the canvas cannot paint.
function measure(
  bar: HTMLElement,
  source: PanelPaint["rows"],
): PlacedRow[] | Unmeasured {
  const measured = measureBar(bar, pictureOf(source));
  if ("unmeasured" in measured) return measured;
  const refuse = (unmeasured: string): Unmeasured => ({ unmeasured });
  const base = bar.getBoundingClientRect();
  const placed: PlacedRow[] = [];
  const positions: Array<{ element: HTMLElement; x: number; y: number }> = [];
  const offsets: Array<{
    element: HTMLElement;
    x: number;
    y: number;
    width: number;
  }> = [];
  for (const [y, row] of source.entries()) {
    if (row.runs.some((run) => mayReorder.test(run.text)))
      return refuse(`row ${y} holds text the browser may reorder`);
    const line = bar.children[y];
    if (!line || line.children.length !== row.runs.length)
      return refuse(`row ${y}'s DOM does not hold its ${row.runs.length} runs`);
    const rect = line.getBoundingClientRect();
    positions.push({
      element: line as HTMLElement,
      x: base.left - rect.left,
      y: base.top - rect.top,
    });
    const edges: number[] = [];
    const columns = new Map<number, number>([[0, 0]]);
    const slots: GlyphSlot[] = [];
    const glyphs = measured.lines[y]!;
    let column = 0;
    const runs: PlacedRun[] = [];
    let text = "";
    for (const [x, run] of row.runs.entries()) {
      const element = line.children[x] as HTMLElement;
      const box = element.getBoundingClientRect();
      offsets.push({
        element,
        x: base.left - box.left,
        y: base.top - box.top,
        width: box.width,
      });
      for (const slot of element.querySelectorAll<HTMLElement>(
        ".paint-glyph",
      )) {
        const node = slot.firstChild as Text | null;
        if (!node || node.nodeType !== Node.TEXT_NODE)
          return refuse(`row ${y} has a glyph slot without text`);
        const original = node.data;
        const glyph = glyphs[slots.length];
        if (!glyph || glyph.text !== original)
          return refuse(
            `row ${y}, slot ${slots.length} shows ${JSON.stringify(original)}, not its fitted glyph`,
          );
        const width = glyph.to - glyph.from;
        if (width < 1)
          return refuse(`row ${y}, column ${glyph.from} has no width`);
        const { x: left, w } = glyph.advance;
        const prior = edges[glyph.from];
        if (prior !== undefined && Math.abs(prior - left) > 1)
          return refuse(
            `row ${y}, column ${glyph.from} starts off its neighbour's edge`,
          );
        // The continuation of a wide character can show two narrow glyphs.
        for (let n = 0; n <= width; n++)
          edges[glyph.from + n] = left + (w * n) / width;
        column = glyph.to;
        text += original;
        columns.set(glyph.offset + original.length, glyph.to);
        slots.push({
          node,
          element: slot,
          original,
          emoji: slot.classList.contains("paint-emoji"),
          until: column,
        });
      }
      runs.push({
        until: column,
        run,
        foreground: runColors(run).color,
        top: box.top - base.top,
        bottom: box.bottom - base.top,
      });
    }
    if (slots.length !== glyphs.length)
      return refuse(
        `row ${y} paints ${slots.length} glyphs of ${glyphs.length}`,
      );
    placed.push({
      text,
      runs,
      columns,
      scratchColumns: new Map(),
      edges,
      slots,
      scratchText: new Array(slots.length).fill(""),
      scratchEmoji: new Array(slots.length).fill(false),
      top: rect.top - base.top,
      bottom: rect.bottom - base.top,
    });
  }
  for (const { element, x, y } of positions) {
    element.style.setProperty("--row-x", x + "px");
    element.style.setProperty("--row-y", y + "px");
  }
  for (const { element, x, y, width } of offsets) {
    element.style.setProperty("--palette-width", width + "px");
    element.style.setProperty("--palette-x", x + "px");
    element.style.setProperty("--palette-y", y + "px");
  }
  return placed;
}

function sameGlyphStyle(run: PanelRun, prior: PanelRun): boolean {
  if (
    run.clickable !== prior.clickable ||
    run.action !== prior.action ||
    run.underline !== prior.underline ||
    run.underlineColor !== prior.underlineColor
  )
    return false;
  const { attrs } = run,
    priorAttrs = prior.attrs;
  return (
    attrs.length === priorAttrs.length &&
    attrs.every((attr, i) => attr === priorAttrs[i])
  );
}

// A spinner can change text without moving a single painted boundary.
// Compare terminal columns, since equal UTF-16 lengths need not be equally wide.
function samePaletteRow(
  before: readonly PanelRun[],
  after: readonly PanelRun[],
  oldColumns: ReadonlyMap<number, number>,
  columns: ReadonlyMap<number, number>,
): boolean {
  if (before.length !== after.length) return false;
  let oldEnd = 0,
    end = 0;
  for (let i = 0; i < after.length; i++) {
    const a = before[i]!,
      b = after[i]!;
    if (a.fg !== b.fg || a.bg !== b.bg || !sameGlyphStyle(a, b)) return false;
    oldEnd += a.text.length;
    end += b.text.length;
    const column = columns.get(end);
    if (column === undefined || oldColumns.get(oldEnd) !== column) return false;
  }
  return true;
}

// Why the canvas cannot paint a view. A bar with no size yet is `passing`: it
// paints once laid out. The rest are `lasting`, until the view or the WebKit
// underneath it changes.
export type Unpainted =
  | { readonly kind: "passing"; readonly why: "empty" }
  | {
      readonly kind: "lasting";
      readonly why: "no-css-canvas" | "no-context" | "refused";
    }
  | {
      readonly kind: "lasting";
      readonly why: "unmeasured";
      readonly detail: string;
    };
const lasting = (
  why: Exclude<Extract<Unpainted, { kind: "lasting" }>["why"], "unmeasured">,
): Unpainted => ({ kind: "lasting", why });

export function preparePalette(
  bar: HTMLElement,
  view: PanelPaint,
  scale: number,
  current: PanelPaint = view,
) {
  const doc = bar.ownerDocument as CanvasDocument;
  const width = bar.clientWidth,
    height = bar.clientHeight;
  if (!doc.getCSSCanvasContext) return lasting("no-css-canvas");
  if (!width || !height) return { kind: "passing", why: "empty" } as const;
  const rows = measure(bar, view.rows);
  if ("unmeasured" in rows)
    return {
      kind: "lasting",
      why: "unmeasured",
      detail: rows.unmeasured,
    } as const;
  const pixelsWide = Math.ceil(width * scale),
    pixelsHigh = Math.ceil(height * scale);
  function layer(name: string) {
    const canvas = doc.createElement("canvas");
    canvas.width = pixelsWide;
    canvas.height = pixelsHigh;
    const ink = canvas.getContext("2d");
    const displayed = doc.getCSSCanvasContext!(
      "2d",
      name,
      pixelsWide,
      pixelsHigh,
    );
    if (!ink || !displayed) return;
    ink.setTransform(scale, 0, 0, scale, 0, 0);
    displayed.globalCompositeOperation = "copy";
    return { ink, publish: () => displayed.drawImage(canvas, 0, 0) };
  }
  // A write to a named CSS canvas invalidates the elements using its image.
  // Build the complete palette offscreen before publishing it to those runs.
  const foreground = layer("candybar-ink"),
    background = layer("candybar-paper");
  if (!foreground || !background) return lasting("no-context");
  const ink = foreground.ink,
    paper = background.ink;
  bar.style.setProperty("--palette-size", width + "px " + height + "px");
  const defaults = bar.ownerDocument.defaultView!.getComputedStyle(bar);
  const defaultInk = defaults.color,
    defaultPaper = defaults.backgroundColor;
  const resolve = (color: string) =>
    color === "CanvasText"
      ? defaultInk
      : color === "Canvas"
        ? defaultPaper
        : color;
  const snap = (pixel: number) => Math.round(pixel * scale) / scale;
  // [LAW:effects-at-boundaries] All DOM measurement belongs to scene
  // installation. A paint tick samples immutable coordinates and writes pixels.
  const paint = (next: PanelPaint, previous?: PanelPaint["rows"]): boolean => {
    if (next.rows.length !== rows.length) return false;
    let reuse = previous;
    for (const [y, row] of next.rows.entries()) {
      const position = rows[y]!;
      const oldColumns = position.columns;
      // Color-only motion leaves these strings unchanged. Compare their
      // existing run slices without allocating a joined row on every tick.
      if (!textMatches(position.text, row.runs)) {
        if (!updateText(position, joinRunText(row.runs))) return false;
      }
      if (
        reuse &&
        !samePaletteRow(reuse[y]!.runs, row.runs, oldColumns, position.columns)
      )
        reuse = undefined;
    }
    if (reuse) return true;
    paper.clearRect(0, 0, width, height);
    ink.clearRect(0, 0, width, height);
    for (const [y, row] of next.rows.entries()) {
      const position = rows[y]!;
      let offset = 0,
        index = 0;
      const top = snap(position.top),
        height = snap(position.bottom) - top;
      for (const run of row.runs) {
        if (!run.text) continue;
        const end = offset + run.text.length;
        const from = position.columns.get(offset),
          to = position.columns.get(end);
        if (from === undefined || to === undefined) return false;
        const left = position.edges[from]!,
          right = position.edges[to]!;
        while (position.runs[index] && position.runs[index]!.until <= from)
          index++;
        const { color, backgroundColor } = runColors(run);
        const currentColorSensitive = needsCurrentColor(run);
        if (backgroundColor !== undefined)
          paper.fillStyle = resolve(backgroundColor);
        let paperFrom = from;
        for (let i = index; i < position.runs.length; i++) {
          const placed = position.runs[i]!;
          if (!sameGlyphStyle(run, placed.run)) return false;
          // CSS draws rings and inherited-decoration ink from currentColor.
          // Use the semantic draw if that color would change under the canvas.
          if (currentColorSensitive && color !== placed.foreground)
            return false;
          const paperTo = Math.min(placed.until, to);
          if (backgroundColor !== undefined) {
            const x = snap(position.edges[paperFrom]!);
            const y = snap(Math.max(placed.top, position.top));
            paper.fillRect(
              x,
              y,
              snap(position.edges[paperTo]!) - x,
              snap(Math.min(placed.bottom, position.bottom)) - y,
            );
          }
          paperFrom = paperTo;
          if (placed.until >= to) break;
        }
        const x = snap(left),
          w = snap(right) - x;
        ink.fillStyle = resolve(color);
        ink.fillRect(x, top, w, height);
        offset = end;
      }
      if (offset !== position.text.length) return false;
    }
    background.publish();
    foreground.publish();
    return true;
  };
  const restore = () => {
    // React owns the semantic tree. Give it its last committed text before
    // reconciliation or measurement, including glyphs whose strings it will reuse.
    for (const row of rows)
      for (const slot of row.slots) {
        if (slot.node.data === slot.original) continue;
        slot.node.data = slot.original;
        if (slot.element.classList.contains("paint-emoji") !== slot.emoji)
          slot.element.classList.toggle("paint-emoji", slot.emoji);
      }
    bar.classList.remove("painted");
  };
  // [LAW:no-ambient-temporal-coupling] Refit an accepted frame using the new
  // geometry. If it no longer fits, leave the DOM ready for a fitted draw.
  if (!paint(current)) {
    restore();
    return lasting("refused");
  }
  bar.classList.add("painted");
  // [LAW:one-source-of-truth] Reflow reads the same frame as palette reuse.
  let published = current;
  return {
    kind: "painter" as const,
    paint(next: PanelPaint): boolean {
      if (!paint(next, published.rows)) return false;
      published = next;
      return true;
    },
    presented: (): PanelPaint => published,
    restore,
  };
}
