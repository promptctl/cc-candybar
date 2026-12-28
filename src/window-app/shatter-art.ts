import { partKey } from "../render/part.js";
import { describeFailure } from "../render/paint-failure.js";
import {
  inPixels,
  panelPart,
  pictureOf,
  type PanelRow,
  type Picture,
} from "../render/picture.js";
import { seedByCodePoint, seedIndex } from "../utils/seed.js";
import type { Lettering } from "./shatter-motion.js";
import { fitMaterial, rowHeight, type Layout } from "./shatter-layout.js";
import { CLAUDE_STATUSLINE_INSET } from "../render/statusline-geometry.js";
import { measureBar } from "./geometry.js";
type Grid = readonly number[];

export interface PanelArtwork {
  rows: readonly PanelRow[];
  terminalWidth?: number;
}

// The WebKit labels and the terminal cells are two ways of fitting the
// same material. Measure only here. The scene runs in prototype units.
export function measureArt(
  bar: HTMLElement,
  { rows, terminalWidth }: PanelArtwork,
  barRows: readonly number[] | undefined,
  seed: number,
  grid: Grid,
  includeMenu = false,
) {
  const bounds = bar.getBoundingClientRect();
  const doc = bar.ownerDocument;
  const style = doc.defaultView!.getComputedStyle(bar);
  const line = parseFloat(style.lineHeight);
  const active = rows.map(({ role }, i) =>
    role
      ? role === "bar" || (includeMenu && role === "menu")
      : (barRows?.includes(i) ?? true),
  );
  const picture = pictureOf(
    rows.map(({ runs }, i) => ({
      runs: runs.map((run) => ({
        ...run,
        [partKey]: panelPart(run) ?? { kind: "body" as const, key: "\0" + i },
      })),
    })),
    { foreground: style.color, background: style.backgroundColor },
  );
  const measured =
    terminalWidth === undefined
      ? measureBar(bar, picture, bounds)
      : inPixels(picture, ({ row, from, to }) => ({
          x: (CLAUDE_STATUSLINE_INSET + from) * terminalWidth,
          y: row * line,
          w: (to - from) * terminalWidth,
          h: line,
        }));
  if ("why" in measured) throw Error(describeFailure(measured));
  const scale = line / rowHeight;
  const { width, height } = bounds;
  const visible = measured.lines.filter((_, i) => active[i]);
  // Computed style is live. Finish reading it before the controls change.
  const paint = {
    background: style.backgroundColor,
    font: `${parseFloat(style.fontSize) / scale}px ${style.fontFamily}`,
  };
  const bottom = active.lastIndexOf(true) + 1;
  return (previous?: Surface, anchor?: Origin) => {
    const { surface, origin } = panelSurface(
      doc,
      { units: "pixels", lines: visible },
      grid,
      seed,
      scale,
      width,
      paint,
      anchor,
      previous,
    );
    const viewport = {
      background: paint.background,
      width,
      height,
      scale,
      left: -origin.x,
      top: origin.bottom - bottom * rowHeight,
    };
    return { surface, viewport, active, line, origin };
  };
}

interface Origin {
  x: number;
  bottom: number;
}

export function panelSurface(
  doc: Document,
  picture: Picture<"pixels">,
  grid: Grid,
  seed: number,
  scale: number,
  width: number,
  paint: { background: string; font: string },
  anchor?: Origin,
  previous?: { seed: number; segments: Layout },
) {
  // Use one rounded boundary for both sides of a fractional cell.
  const column = (x: number) => Math.round(Math.min(width, x) / scale);
  const right = Math.max(
    0,
    ...picture.lines.map((line) => {
      const last = line.at(-1)?.box;
      return last ? column(last.x + last.w) : 0;
    }),
  );
  const center = anchor?.x ?? Math.floor(right / 2);
  // Anchor long, wrapped statuslines above the physical floor.
  const bottom =
    anchor?.bottom ?? (1 + Math.min(4, picture.lines.length) / 2) * rowHeight;
  const lines = picture.lines.map((line, row) =>
    line.map((g) => {
      const left = column(g.box.x);
      const w = column(g.box.x + g.box.w) - left;
      return {
        ...g,
        row,
        box: {
          x: left - center,
          y: bottom + (row - picture.lines.length) * rowHeight,
          w,
          h: rowHeight,
        },
      };
    }),
  );
  const { segments, labels } = fitMaterial(
    { units: "pixels", lines },
    grid,
    seed,
    previous,
  );
  const origin = { x: center, bottom };
  if (!segments.length) return { surface: undefined, origin };
  const surface = {
    seed,
    segments,
    atlas: () => atlas(doc, segments, labels, seed, paint, grid),
  };
  return { surface, origin };
}
export type Surface = NonNullable<ReturnType<typeof panelSurface>["surface"]>;

const alphabet =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#$%&*+<=>?@";

function font(doc: Document) {
  return (
    "18px " +
    doc
      .defaultView!.getComputedStyle(doc.documentElement)
      .getPropertyValue("--mono")
      .trim()
  );
}

// Rasterize a fitted glyph in the actual panel font. A straight triangular
// approximation leaves seams where the font has a rounded tip.
export function contour(doc: Document): Grid {
  const canvas = doc.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.font = font(doc);
  const width = Math.round(ctx.measureText("0").width);
  canvas.width = width * 2;
  canvas.height = rowHeight * 2;
  ctx.font = font(doc);
  const mark = "\ue0b0",
    m = ctx.measureText(mark);
  ctx.scale(
    canvas.width / (m.actualBoundingBoxLeft + m.actualBoundingBoxRight),
    canvas.height / (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent),
  );
  ctx.fillText(mark, m.actualBoundingBoxLeft, m.actualBoundingBoxAscent);
  const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  return Array.from({ length: rowHeight }, (_, y) => {
    let x = canvas.width;
    while (x > 0 && rgba[(2 * y * canvas.width + x) * 4 - 1]! < 128) x--;
    return x / canvas.width;
  });
}

type Material = ReturnType<typeof fitMaterial>;
function atlas(
  doc: Document,
  segments: Material["segments"],
  labels: Material["labels"],
  seed: number,
  { background, font }: { background: string; font: string },
  grid: Grid,
) {
  // A scramble uploads the whole atlas. Fill gaps beside shorter labels
  // before growing it. Leave a gutter for linear texture filtering.
  const width = Math.max(...segments.map((s) => s.box.w));
  const ends: number[] = [];
  const slots = segments.map(({ box }) => {
    let row = ends.findIndex((x) => x + box.w <= width);
    if (row === -1) row = ends.length;
    const x = ends[row] ?? 0;
    ends[row] = x + box.w + 1;
    return { x, y: row * rowHeight };
  });
  const height = ends.length * rowHeight;
  const canvas = doc.createElement("canvas");
  canvas.width = 2 * width;
  canvas.height = 2 * height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.scale(2, 2);
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  const rows = labels.map(({ glyphs }, i) => {
    const { box, rows } = segments[i]!;
    const base = glyphs[0]!.paper ?? background;
    const { x, y } = slots[i]!;
    const mask = new Path2D();
    rows.forEach(({ left, right }, n) =>
      mask.rect(x + left - box.x, y + n, right - left, 1),
    );
    let count = 0;
    const cells = glyphs.map((g) => ({
      x: x + g.box.x - box.x,
      w: g.box.w,
      fg: g.foreground,
      bg: g.paper ?? background,
      ink: g.ink,
      text: g.text,
      font:
        (g.run.attrs?.includes("italic") ? "italic " : "") +
        (g.run.attrs?.includes("bold") ? "bold " : "") +
        font,
      order: g.ink && g.part?.kind === "body" ? ++count : 0,
      keys: Array.from({ length: g.to - g.from }, (_, n) =>
        seedByCodePoint(seed, g.row + ":" + (g.from + n)),
      ),
    }));
    let cached = "";
    return (clock?: Lettering) => {
      const resolved = clock ? Math.floor(count * clock.resolved) : count;
      const stamp =
        clock && resolved < count ? clock.draw + "/" + resolved : "live";
      if (cached === stamp) return false;
      cached = stamp;
      ctx.clearRect(x, y, box.w, rowHeight);
      ctx.save();
      ctx.clip(mask);
      ctx.fillStyle = base;
      ctx.fillRect(x, y, box.w, rowHeight);
      for (const cell of cells) {
        if (cell.bg !== base) {
          ctx.fillStyle = cell.bg;
          ctx.fillRect(cell.x, y, cell.w, rowHeight);
        }
        if (!cell.ink) continue;
        const text =
          clock && cell.order > resolved
            ? cell.keys
                .map(
                  (k) => alphabet[seedIndex(k + clock.draw, alphabet.length)],
                )
                .join("")
            : cell.text;
        ctx.fillStyle = cell.fg;
        // The material boundary and all painted dividers share one outline.
        if (text === "\ue0b0" || text === "\ue0b2") {
          grid.forEach((fraction, line) => {
            const w = Math.round(fraction * cell.w * 2) * 0.5;
            const x = text === "\ue0b0" ? cell.x : cell.x + cell.w - w;
            ctx.fillRect(x, y + line, w, 1);
          });
        } else {
          ctx.font = cell.font;
          ctx.fillText(
            text,
            cell.x + cell.w / 2,
            y + rowHeight / 2 + 1,
            cell.w,
          );
        }
      }
      ctx.restore();
      return true;
    };
  });
  return {
    width,
    height,
    slots,
    pixels: { width: canvas.width, height: canvas.height },
    update(state: ReadonlyArray<{ lettering?: Lettering }>) {
      let dirty = false;
      rows.forEach((paint, i) => {
        if (paint(state[i]!.lettering)) dirty = true;
      });
      if (!dirty) return;
      // Transfer the pixels directly. Uploading a canvas as a WebGL
      // texture forces WebKit to synchronize both rendering contexts.
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return new Uint8Array(pixels.data.buffer);
    },
  };
}
