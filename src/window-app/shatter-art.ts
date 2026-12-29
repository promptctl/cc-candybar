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
    rows.map(({ runs, role }, i) => ({
      runs: runs.map((run) => {
        const part = panelPart(run) ?? {
          kind: "body" as const,
          key: "\0" + (role ?? "") + (rows.length - i),
        };
        // Plain panel rows have no logical line name. The role still
        // separates a drop from its trigger in the ordinary bar.
        return {
          ...run,
          [partKey]:
            part.kind === "body" && role === "menu"
              ? { ...part, menuRow: part.menuRow ?? "" }
              : part,
        };
      }),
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
  // A menu can be departing above the target controls. Full layouts
  // share the bottom edge of the enlarged bar. Previews keep their row.
  const bottom = includeMenu
    ? height / scale
    : (active.lastIndexOf(true) + 1) * rowHeight;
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
      top: origin.bottom - bottom,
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
    labels,
    atlas: (scramble: boolean) =>
      atlas(doc, segments, labels, seed, paint, grid, scramble),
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
  scramble: boolean,
) {
  // Fill gaps beside shorter labels before growing the sheet. Leave a
  // gutter for linear texture filtering.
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
  const ctx = page(doc, width, height);
  const palette = page(doc, width, ends.length * 2, 1);
  const fonts = new Map<string, number>();
  const choices = new Float32Array(width * ends.length * 4);
  let widest = 0;
  const selectors = labels.map(({ glyphs }, i) => {
    const { box, rows, group } = segments[i]!;
    const { x, y } = slots[i]!;
    const row = y / rowHeight;
    const mask = new Path2D();
    rows.forEach(({ left, right }, n) =>
      mask.rect(x + left - box.x, y + n, right - left, 1),
    );
    ctx.save();
    ctx.clip(mask);
    const base = glyphs[0]!.paper ?? background;
    ctx.fillStyle = base;
    ctx.fillRect(x, y, box.w, rowHeight);
    let count = 0;
    const cells = [];
    for (const g of glyphs) {
      const left = x + g.box.x - box.x;
      const w = g.box.w;
      const paper = g.paper ?? background;
      if (paper !== base) {
        ctx.fillStyle = paper;
        ctx.fillRect(left, y, w, rowHeight);
      }
      // Both sides of a join share a cell. Each segment emits the
      // pigment on its side of the cut, including the last arrow tip.
      const arrow =
        g.ink &&
        g.part?.kind === "join" &&
        ((g.text === "\ue0b0" && g.part.left === group) ||
          (g.text === "\ue0b2" && g.part.right === group));
      palette.fillStyle = arrow ? g.foreground : paper;
      palette.fillRect(left, row * 2, w, 1);
      if (!g.ink) continue;
      ctx.fillStyle = g.foreground;
      if (g.text === "\ue0b0" || g.text === "\ue0b2") {
        // Dividers and the cut geometry share the same fitted contour.
        grid.forEach((fraction, line) => {
          const reach = Math.round(fraction * w * 2) * 0.5;
          ctx.fillRect(
            g.text === "\ue0b0" ? left : left + w - reach,
            y + line,
            reach,
            1,
          );
        });
        continue;
      }
      const face =
        (g.run.attrs?.includes("italic") ? "italic " : "") +
        (g.run.attrs?.includes("bold") ? "bold " : "") +
        font;
      ctx.font = face;
      ctx.fillText(g.text, left + w / 2, y + rowHeight / 2 + 1, w);
      if (!scramble || g.part?.kind !== "body") continue;
      const order = ++count;
      palette.fillStyle = g.foreground;
      palette.fillRect(left, row * 2 + 1, w, 1);
      if (!fonts.has(face)) fonts.set(face, fonts.size);
      const style = fonts.get(face)!;
      const columns = g.to - g.from;
      // A double-width glyph becomes two independently seeded letters.
      for (let n = 0; n < columns; n++) {
        const a = left + Math.round((w * n) / columns);
        const b = left + Math.round((w * (n + 1)) / columns);
        if (b <= a) continue;
        widest = Math.max(widest, b - a);
        cells.push({
          order,
          style,
          start: row * width + a,
          end: row * width + b,
          center: (a + b) / 2,
          width: b - a,
          seed: seedByCodePoint(seed, g.row + ":" + (g.from + n)),
        });
      }
    }
    ctx.restore();
    return { count, cells };
  });

  // Cache coverage independently of the foreground and paper. A gradient
  // can have a different color in every cell but needs only one alphabet.
  ctx.font = font;
  const advance = ctx.measureText("M").width;
  // Wide fallback cells must sample blank space beside a letter, even
  // when the panel font is narrower than the terminal grid.
  const stride = Math.ceil(Math.max(advance, widest)) + 2;
  const letters = page(
    doc,
    fonts.size ? stride * alphabet.length : 1,
    fonts.size ? fonts.size * rowHeight : 1,
  );
  for (const [face, index] of fonts) {
    letters.font = face;
    for (let n = 0; n < alphabet.length; n++)
      letters.fillText(
        alphabet[n]!,
        (n + 0.5) * stride,
        (index + 0.5) * rowHeight + 1,
      );
  }
  const updates = selectors.map(({ count, cells }) => {
    let draw: number | undefined;
    let resolved = count;
    return (clock?: Lettering) => {
      const next = clock ? Math.floor(count * clock.resolved) : count;
      const tick = next < count ? clock?.draw : undefined;
      if (tick === draw && next === resolved) return false;
      for (const c of cells) {
        if (!clock || c.order <= next) {
          if (c.order > resolved) choices.fill(0, c.start * 4, c.end * 4);
          continue;
        }
        const glyph = seedIndex(c.seed + clock.draw, alphabet.length);
        const scale = Math.max(1, advance / c.width);
        const offset = (glyph + 0.5) * stride - c.center * scale;
        for (let j = c.start * 4; j < c.end * 4; j += 4) {
          choices[j] = offset;
          choices[j + 1] = c.style * rowHeight;
          choices[j + 2] = scale;
        }
      }
      draw = tick;
      resolved = next;
      return true;
    };
  });
  return {
    width,
    height,
    slots,
    pixels: pixels(ctx),
    palette: pixels(palette),
    letters: pixels(letters),
    choices: { data: choices, width, height: ends.length },
    update(state: ReadonlyArray<{ lettering?: Lettering }>) {
      let dirty = false;
      updates.forEach((update, i) => {
        if (update(state[i]!.lettering)) dirty = true;
      });
      return dirty;
    },
  };
}

function page(doc: Document, width: number, height: number, ratio = 2) {
  const canvas = doc.createElement("canvas");
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.scale(ratio, ratio);
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  return ctx;
}

function pixels(ctx: CanvasRenderingContext2D) {
  const { width, height } = ctx.canvas;
  return {
    width,
    height,
    data: new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer),
  };
}
