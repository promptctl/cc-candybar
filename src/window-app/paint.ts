import type { PanelPaint } from "../bar-window/page-engine.js";

export type Run = PanelPaint["rows"][number]["runs"][number];

export function runColors(run: Run) {
  const reverse = run.attrs?.includes("reverse");
  return {
    color: reverse ? (run.bg ?? "Canvas") : (run.fg ?? "CanvasText"),
    backgroundColor: reverse
      ? (run.fg ?? "CanvasText")
      : (run.bg ?? "transparent"),
  };
}

const clusters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const nativeEmoji = /[\p{Emoji_Presentation}\uFE0F\u20E3]/u;

// Leave multi-code-point emoji to the font rasterizer. Clipping a single
// foreground paint to the entire glyph would flatten its original colors.
export function glyphs(value: string) {
  const pieces: Array<{ text: string; emoji: boolean; offset: number }> = [];
  for (const { segment, index } of clusters.segment(value)) {
    const emoji = nativeEmoji.test(segment) && !segment.includes("\uFE0E");
    const last = pieces.at(-1);
    if (last && last.emoji === emoji) last.text += segment;
    else pieces.push({ text: segment, emoji, offset: index });
  }
  return pieces;
}

type CanvasDocument = Document & {
  getCSSCanvasContext?(
    type: "2d",
    name: string,
    width: number,
    height: number,
  ): CanvasRenderingContext2D | null;
};

interface PlacedRun {
  readonly until: number;
  readonly run: Run;
}
interface PlacedRow {
  readonly text: string;
  readonly boundaries: ReadonlyMap<number, number>;
  readonly runs: readonly PlacedRun[];
  readonly top: number;
  readonly bottom: number;
}

function measure(
  bar: HTMLElement,
  source: PanelPaint["rows"],
): PlacedRow[] | undefined {
  const doc = bar.ownerDocument;
  const base = bar.getBoundingClientRect();
  const placed: PlacedRow[] = [];
  const range = doc.createRange();
  const offsets: Array<{ element: HTMLElement; x: number; y: number }> = [];
  for (const [y, row] of source.entries()) {
    const line = bar.children[y];
    if (!line || line.children.length !== row.runs.length) return;
    const rect = line.getBoundingClientRect();
    const boundaries = new Map<number, number>();
    const runs: PlacedRun[] = [];
    let text = "";
    for (const [x, run] of row.runs.entries()) {
      const element = line.children[x] as HTMLElement;
      const box = element.getBoundingClientRect();
      offsets.push({ element, x: base.left - box.left, y: base.top - box.top });
      const nodes = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = nodes.nextNode())) {
        const content = node.textContent ?? "";
        for (const { segment, index } of clusters.segment(content)) {
          range.setStart(node, index);
          range.setEnd(node, index + segment.length);
          const cell = range.getBoundingClientRect();
          const start = text.length + index;
          const left = cell.left - base.left;
          const prior = boundaries.get(start);
          // Bidirectional text can put adjacent logical cells far apart.
          // The normal WebKit text draw handles that geometry.
          if (prior !== undefined && Math.abs(prior - left) > 1) return;
          boundaries.set(start, left);
          boundaries.set(start + segment.length, cell.right - base.left);
        }
        text += content;
      }
      runs.push({ until: text.length, run });
    }
    placed.push({
      text,
      runs,
      boundaries,
      top: rect.top - base.top,
      bottom: rect.bottom - base.top,
    });
  }
  for (const { element, x, y } of offsets) {
    element.style.setProperty("--palette-x", x + "px");
    element.style.setProperty("--palette-y", y + "px");
  }
  return placed;
}

function sameGlyphStyle(run: Run, prior: Run): boolean {
  return (
    run.clickable === prior.clickable &&
    run.action === prior.action &&
    run.underline === prior.underline &&
    run.underlineColor === prior.underlineColor &&
    (run.attrs ?? []).join(" ") === (prior.attrs ?? []).join(" ")
  );
}

export function preparePalette(
  bar: HTMLElement,
  view: PanelPaint,
  scale: number,
) {
  const doc = bar.ownerDocument as CanvasDocument;
  const width = bar.clientWidth,
    height = bar.clientHeight;
  if (!doc.getCSSCanvasContext || !width || !height) return;
  const rows = measure(bar, view.rows);
  if (!rows) return;
  const canvas = (name: string) =>
    doc.getCSSCanvasContext!(
      "2d",
      name,
      Math.ceil(width * scale),
      Math.ceil(height * scale),
    );
  const ink = canvas("candybar-ink");
  const paper = canvas("candybar-paper");
  if (!ink || !paper) return;
  ink.setTransform(scale, 0, 0, scale, 0, 0);
  paper.setTransform(scale, 0, 0, scale, 0, 0);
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
  const paint = (next: PanelPaint): boolean => {
    if (next.rows.length !== rows.length) return false;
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
        const left = position.boundaries.get(offset),
          right = position.boundaries.get(end);
        if (
          left === undefined ||
          right === undefined ||
          !position.text.startsWith(run.text, offset)
        )
          return false;
        while (position.runs[index] && position.runs[index]!.until <= offset)
          index++;
        for (let i = index; i < position.runs.length; i++) {
          const placed = position.runs[i]!;
          if (!sameGlyphStyle(run, placed.run)) return false;
          // CSS draws outlines and inherited-decoration ink from currentColor.
          // Use the semantic draw if that color would change under the canvas.
          if (
            ((run.underline && !run.underlineColor) ||
              run.attrs?.some((a) =>
                ["strike", "overline", "frame", "encircle"].includes(a),
              )) &&
            runColors(run).color !== runColors(placed.run).color
          )
            return false;
          if (placed.until >= end) break;
        }
        const { color, backgroundColor } = runColors(run);
        const x = snap(left),
          w = snap(right) - x;
        if (backgroundColor !== "transparent") {
          paper.fillStyle = resolve(backgroundColor);
          paper.fillRect(x, top, w, height);
        }
        ink.fillStyle = resolve(color);
        ink.fillRect(x, top, w, height);
        offset = end;
      }
      if (offset !== position.text.length) return false;
    }
    return true;
  };
  if (!paint(view)) return;
  bar.classList.add("painted");
  return paint;
}
