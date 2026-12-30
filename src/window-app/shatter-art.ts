import { fillRasterText } from "@promptctl/motion";
import { partKey } from "../render/part.js";
import { describeFailure } from "../render/paint-failure.js";
import {
  inPixels,
  panelPart,
  pictureOf,
  type Glyph,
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
    ink: {
      font: paint.font,
      grid,
      rows: labels.map(({ glyphs, segment }) =>
        glyphs.map((glyph) => mark(glyph, segment.group, paint)),
      ),
    },
  };
  return { surface, origin };
}
export type Surface = NonNullable<ReturnType<typeof panelSurface>["surface"]>;

// [LAW:one-source-of-truth] Equality and drawing use the same resolved
// paint operands. Logical run identities and actions belong to the layout.
type Letter = [color: string, text: string, face: string];
type Mark = readonly [
  x: number,
  width: number,
  paper: string,
  palette: string,
  ...(
    | [kind: "blank"]
    | [kind: "divider", color: string, dir: "left" | "right"]
    | [kind: "letter", ...Letter]
    | [kind: "body", ...Letter, row: number, from: number, to: number]
  ),
];

function mark(
  g: Glyph,
  group: string,
  { background, font }: { background: string; font: string },
): Mark {
  const { x, w } = g.box;
  const paper = g.paper ?? background;
  if (!g.ink) return [x, w, paper, paper, "blank"];
  const color = g.foreground;
  if (g.text === "\ue0b0" || g.text === "\ue0b2") {
    const side = g.text === "\ue0b0" ? "left" : "right";
    // Both sides of a join share a cell and emit their own pigment.
    const palette =
      g.part?.kind === "join" && g.part[side] === group ? color : paper;
    return [x, w, paper, palette, "divider", color, side];
  }
  const face =
    (g.run.attrs?.includes("italic") ? "italic " : "") +
    (g.run.attrs?.includes("bold") ? "bold " : "") +
    font;
  return g.part?.kind === "body"
    ? [x, w, paper, paper, "body", color, g.text, face, g.row, g.from, g.to]
    : [x, w, paper, paper, "letter", color, g.text, face];
}

function equal<T>(a: readonly T[], b: readonly T[]) {
  return a === b || (a.length === b.length && a.every((x, i) => x === b[i]));
}

export function sameInk(a: Surface["ink"], b: Surface["ink"]) {
  return (
    a === b ||
    (a.font === b.font &&
      equal(a.grid, b.grid) &&
      a.rows.length === b.rows.length &&
      a.rows.every(
        (row, i) =>
          row.length === b.rows[i]!.length &&
          row.every((mark, j) => equal(mark, b.rows[i]![j]!)),
      ))
  );
}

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
  fillRasterText(ctx, mark, m.actualBoundingBoxLeft, m.actualBoundingBoxAscent);
  const { width: w, data: rgba } = pixels(ctx);
  canvas.width = canvas.height = 1;
  return Array.from({ length: rowHeight }, (_, y) => {
    let x = w;
    while (x > 0 && rgba[(2 * y * w + x) * 4 - 1]! < 128) x--;
    return x / w;
  });
}

interface Alphabet {
  faces: readonly string[];
  stride: number;
  image: ReturnType<typeof pixels>;
}

export function atlas(
  scratch: ReturnType<typeof atlasScratch>,
  { seed, segments, ink: { font, grid, rows: marks } }: Surface,
  scramble: boolean,
  previous?: Alphabet,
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
  const ctx = scratch.paint(width, height);
  const palette = scratch.palette(width, ends.length * 2);
  const fonts = new Map<string, number>();
  const choices = new Float32Array(width * ends.length * 4);
  let widest = 0;
  const selectors = marks.map((glyphs, i) => {
    const { box, rows } = segments[i]!;
    const { x, y } = slots[i]!;
    const row = y / rowHeight;
    const mask = new Path2D();
    rows.forEach(({ left, right }, n) =>
      mask.rect(x + left - box.x, y + n, right - left, 1),
    );
    ctx.save();
    ctx.clip(mask);
    const base = glyphs[0]![2];
    ctx.fillStyle = base;
    ctx.fillRect(x, y, box.w, rowHeight);
    let count = 0;
    const cells = [];
    for (const glyph of glyphs) {
      const [x0, w, paper, swatch, kind, color] = glyph;
      const left = x + x0 - box.x;
      if (paper !== base) {
        ctx.fillStyle = paper;
        ctx.fillRect(left, y, w, rowHeight);
      }
      palette.fillStyle = swatch;
      palette.fillRect(left, row * 2, w, 1);
      if (kind === "blank") continue;
      ctx.fillStyle = color;
      if (kind === "divider") {
        // Dividers and the cut geometry share the same fitted contour.
        grid.forEach((fraction, line) => {
          const reach = Math.round(fraction * w * 2) * 0.5;
          ctx.fillRect(
            glyph[6] === "left" ? left : left + w - reach,
            y + line,
            reach,
            1,
          );
        });
        continue;
      }
      const [, , , , , , text, face] = glyph;
      ctx.font = face;
      fillRasterText(ctx, text, left + w / 2, y + rowHeight / 2 + 1, w);
      if (!scramble || kind !== "body") continue;
      const [, , , , , , , , line, from, to] = glyph;
      const order = ++count;
      palette.fillStyle = color;
      palette.fillRect(left, row * 2 + 1, w, 1);
      if (!fonts.has(face)) fonts.set(face, fonts.size);
      const style = fonts.get(face)!;
      const columns = to - from;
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
          seed: seedByCodePoint(seed, line + ":" + (from + n)),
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
  const faces = [...fonts.keys()];
  const letters =
    previous?.stride === stride && equal(previous.faces, faces)
      ? previous
      : { faces, stride, image: alphabetPixels(scratch, faces, stride) };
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
    letters,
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

function alphabetPixels(
  scratch: ReturnType<typeof atlasScratch>,
  faces: readonly string[],
  stride: number,
) {
  const letters = scratch.letters(
    faces.length ? stride * alphabet.length : 1,
    faces.length ? faces.length * rowHeight : 1,
  );
  faces.forEach((face, index) => {
    letters.font = face;
    for (let n = 0; n < alphabet.length; n++)
      fillRasterText(
        letters,
        alphabet[n]!,
        (n + 0.5) * stride,
        (index + 0.5) * rowHeight + 1,
      );
  });
  return pixels(letters);
}

// [LAW:no-ambient-temporal-coupling] A stage side owns its reusable canvas
// backing independently of its changing sheets. Snapshots own their pixels.
export function atlasScratch(doc: Document) {
  function page(ratio: number) {
    let ctx: CanvasRenderingContext2D | undefined;
    return {
      reset(width: number, height: number) {
        const canvas = ctx?.canvas ?? doc.createElement("canvas");
        if (canvas.width !== width * ratio) canvas.width = width * ratio;
        if (canvas.height !== height * ratio) canvas.height = height * ratio;
        ctx ??= canvas.getContext("2d", { willReadFrequently: true })!;
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, width, height);
        ctx.textBaseline = "middle";
        ctx.textAlign = "center";
        return ctx;
      },
      clear() {
        if (!ctx) return;
        ctx.canvas.width = ctx.canvas.height = 1;
        ctx = undefined;
      },
    };
  }
  const paint = page(2),
    palette = page(1),
    letters = page(2);
  return {
    paint: paint.reset,
    palette: palette.reset,
    letters: letters.reset,
    clear() {
      paint.clear();
      palette.clear();
      letters.clear();
    },
  };
}

function pixels(ctx: CanvasRenderingContext2D) {
  const { width, height } = ctx.canvas;
  return {
    width,
    height,
    data: new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer),
  };
}
