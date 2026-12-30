import { displayClock } from "./scheduler.js";
import {
  ColorSpec,
  type TerminalColors,
  type Segment,
  cellLen,
  graphemes,
  type FlexStripFit,
} from "@promptctl/rich-js";
import {
  MotionError,
  type ActionAt,
  type Clock,
  type Reading,
  type Vec,
} from "./contract.js";
import {
  fitted,
  type Layout,
  type Placement,
  type Member,
  type Stamp,
  type Region,
  type Triangle,
} from "./layout.js";

import {
  copyCanvas,
  inkContext,
  lettering,
  type Ink,
  type GlyphSlot,
} from "./ink.js";
import { rectangle } from "./geometry.js";
import { fillRasterText } from "./canvas-text.js";

export interface Geometry {
  readonly cellPx: Vec;
  readonly originPx: Vec;
}
interface Fitted<K> {
  readonly fit: FlexStripFit<K>;
  readonly ink?: ReadonlyMap<K, Ink>;
  readonly geometry: Geometry;
  readonly action: ActionAt<K>;
  readonly terminal?: TerminalColors;
  readonly fontFamily?: string;
}

export type RichCommit<K> =
  | { readonly state: "pending" }
  | {
      readonly state: "failed";
      readonly revision: number;
      readonly error: Error;
    }
  | (Stamp & { readonly state: "ready" } & Fitted<K>);

// [LAW:one-source-of-truth] Terminal defaults belong to the host. Resolve
// only the painted side of a cap, which may face an unpainted cell.
function paint(
  spec: ColorSpec | undefined,
  terminal: TerminalColors | undefined,
  foreground: boolean,
) {
  const colour = spec ?? ColorSpec.default();
  if (colour.isDefault && !terminal)
    throw new MotionError("Supply the terminal theme for default colours");
  const rgb = colour.getTruecolor(terminal, foreground);
  if (rgb.alpha !== 1)
    throw new MotionError("The control requires opaque colours");
  return rgb.rgb;
}

function inscribe(
  ctx: CanvasRenderingContext2D,
  patch: Patch,
  left: number,
  top: number,
  [cw, ch]: Vec,
  terminal: TerminalColors | undefined,
  fontFamily: string,
  deferred?: Array<(slots: GlyphSlot[]) => void>,
) {
  const { segment, start, offset, end, row } = patch;
  const style = segment.style;
  const { bold, italic, reverse, ...unsupported } = style?.attributes ?? {};
  if (
    segment.isControl ||
    style?.caret ||
    style?.link ||
    Object.values(unsupported).some(Boolean)
  )
    throw new MotionError("Unsupported terminal decoration or control");

  const foreground = paint(style?.color, terminal, true);
  const background = paint(style?.bgcolor, terminal, false);
  const x = (start - left) * cw,
    y = (row - top) * ch;
  const width = (end - start) * cw;
  ctx.fillStyle = reverse ? foreground : background;
  ctx.fillRect(x, y, width, ch);
  // Keep the original segment clip, including a fractional divider at a
  // join. Only animated body text waits for the bare paper to be saved.
  function write(slots?: GlyphSlot[]) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, width, ch);
    ctx.clip();
    ctx.fillStyle = reverse ? background : foreground;
    ctx.font = `${italic ? "italic " : ""}${bold ? "bold " : ""}${ch * 0.78}px ${fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const first = start - left + offset;
    let column = first;
    for (const glyph of graphemes(segment.text)) {
      // [LAW:one-source-of-truth] RichJS supplies advances. One glyph can
      // cover two cells and survive a physical cut through its middle.
      const advance = cellLen(glyph);
      fillRasterText(
        ctx,
        glyph,
        (column + advance / 2) * cw,
        y + ch / 2,
        advance * cw,
      );
      if (slots && advance > 0)
        slots.push({
          glyph,
          row: row - top,
          col: column,
          x: column * cw,
          y,
          width: advance * cw,
          height: ch,
          font: ctx.font,
          foreground: ctx.fillStyle,
        });
      column += advance;
    }
    ctx.restore();
    if (column !== first + segment.cellLength)
      throw new MotionError("Glyph advances do not match the fitted cells");
  }
  if (deferred && patch.part === "body") deferred.push(write);
  else write();
}

// [LAW:one-source-of-truth] A cut is a fraction of the sheet's width. It
// lies on the boundary before column k exactly when k / columns is that
// same fraction, even where fraction × columns rounds off k. Otherwise it
// passes through a cell, and each piece holds part of that cell.
function inCells(fraction: number, columns: number) {
  const k = Math.round(fraction * columns);
  return k / columns === fraction ? k : fraction * columns;
}

/** The body cells a face carries: its terminal row and sheet columns. */
interface Carried {
  readonly row: number;
  readonly from: number;
  readonly to: number;
}

interface Patch {
  row: number;
  start: number;
  end: number;
  segment: Segment;
  offset: number;
  part: "body" | "divider" | "tip" | "notch";
}

// [LAW:one-source-of-truth] One fitted separator supplies both its paint
// and its physical partition. Caps omit the side facing the terminal.
function partition<K>(fit: FlexStripFit<K>) {
  const members = new Map<K, Patch[]>();
  for (const key of fit.spansByKey.keys()) members.set(key, []);
  for (const line of fit.lines)
    for (const { row, start, end, segment, part } of line) {
      if (start === end || part.kind === "space") continue;
      function give(key: K, kind: Patch["part"], from = start, to = end) {
        const patches = members.get(key);
        if (!patches) throw new MotionError("The fitted run has no member");
        patches.push({
          row,
          start: from,
          end: to,
          segment,
          offset: start - from,
          part: kind,
        });
      }
      if (part.kind === "body") give(part.key, "body");
      else if (segment.text === "\uE0B0" && end - start === 1) {
        if (part.left !== null) give(part.left, "tip");
        if (part.right !== null) give(part.right, "notch");
      } else if (
        segment.text === " | " &&
        end - start === 3 &&
        part.left !== null &&
        part.right !== null
      ) {
        const mid = (start + end) / 2;
        give(part.left, "divider", start, mid);
        give(part.right, "divider", mid, end);
      } else throw new MotionError("Unsupported separator " + segment.text);
    }
  // [LAW:one-source-of-truth] A style change splits ink runs without
  // splitting mass. Check exact coverage before allocating any material.
  for (const [key, patches] of members) {
    const spans = fit.spansByKey.get(key)!;
    let index = 0,
      column = spans[0]?.start;
    for (const patch of patches) {
      if (patch.part !== "body") continue;
      const span = spans[index];
      if (
        !span ||
        patch.row !== span.row ||
        patch.start !== column ||
        patch.end > span.end
      )
        throw new MotionError("Body ink disagrees with the fitted span");
      column = patch.end === span.end ? spans[++index]?.start : patch.end;
    }
    if (index !== spans.length)
      throw new MotionError("Missing ink for a fitted span");
  }
  return members;
}

function sheet<K extends string>(
  doc: Document,
  key: K,
  patches: Patch[],
  host: Fitted<K>,
): Placement {
  const {
    fit,
    geometry: { originPx, cellPx },
    action,
    terminal,
  } = host;
  const [cw, ch] = cellPx;
  const left = Math.min(...patches.map((p) => p.start)),
    top = Math.min(...patches.map((p) => p.row));
  const columns = Math.max(...patches.map((p) => p.end)) - left;
  const lines = Math.max(...patches.map((p) => p.row)) + 1 - top;
  const height = lines * ch;
  const width = columns * cw;
  const run = host.ink?.get(key);
  const deferred: Array<(slots: GlyphSlot[]) => void> | undefined = run && [];
  const ink = doc.createElement("canvas");
  // Keep diagonal edges and rotated strokes sharp without changing mass.
  ink.width = Math.ceil(2 * width);
  ink.height = Math.ceil(2 * height);
  const ctx = inkContext(ink, false);
  if (!ctx) throw new MotionError("Cannot draw control ink");
  ctx.scale(ink.width / width, ink.height / height);
  // A change of text style can split a run without moving any material.
  // The fitted body spans define the footprint independently of the ink.
  const spans = fit.spansByKey.get(key)!;
  // [LAW:one-source-of-truth] Each face records the body cells it carries,
  // so a press resolves its row and cells from the face that won it.
  const triangles: Triangle[] = [];
  const carried: Array<Carried | null> = [];
  function face(triangle: Triangle, cells: Carried | null) {
    triangles.push(triangle);
    carried.push(cells);
  }
  for (const { row, start, end } of spans)
    for (const triangle of rectangle(start - left, row - top, end - start, 1))
      face(triangle, { row, from: start - left, to: end - left });
  const actions = new Map<number, Map<number, Region>>();
  let generation: number | null = null;
  for (const patch of patches) {
    const { row, start, end, segment, part } = patch;
    const x = (start - left) * cw,
      y = (row - top) * ch,
      w = (end - start) * cw;
    if (part === "tip" || part === "notch") {
      const style = segment.style;
      const front = (part === "tip") !== Boolean(style?.reverse);
      ctx.fillStyle = paint(
        front ? style?.color : style?.bgcolor,
        terminal,
        front,
      );
      ctx.fillRect(x, y, w, ch);
      const u = start - left,
        v = row - top,
        tip = end - left;
      const a: Vec = [u, v],
        b: Vec = [tip, v],
        c: Vec = [tip, v + 0.5],
        d: Vec = [tip, v + 1],
        e: Vec = [u, v + 1];
      if (part === "tip") face([a, c, e], null);
      else
        for (const triangle of [
          [a, b, c],
          [c, d, e],
        ] as const)
          face(triangle, null);
      continue;
    }
    if (part === "divider")
      for (const triangle of rectangle(start - left, row - top, end - start, 1))
        face(triangle, null);
    inscribe(
      ctx,
      patch,
      left,
      top,
      cellPx,
      terminal,
      host.fontFamily ?? "monospace",
      deferred,
    );
  }
  let letters;
  if (run && deferred) {
    const paper = copyCanvas(ink).canvas;
    const slots: GlyphSlot[] = [];
    for (const write of deferred) write(slots);
    letters = lettering(run, slots, paper);
  }
  for (const { row, start, end } of spans) {
    const cells = new Map<number, Region>();
    actions.set(row, cells);
    for (let col = start; col < end; col++) {
      const binding = action(key, row, col);
      if (!binding) continue;
      const next = binding.generation;
      if (generation !== null && next !== generation)
        throw new MotionError("Expected one action generation per control");
      generation = next;
      cells.set(col, {
        row: row - top,
        cell: col - start,
        activate: binding.activate.bind(binding),
      });
    }
  }
  return {
    originPx: [originPx[0] + left * cw, originPx[1] + top * ch],
    sizePx: [width, height],
    extent: [columns, lines],
    ink,
    lettering: letters,
    triangles,
    source: key,
    generation,
    // [LAW:one-source-of-truth] Each piece keeps the cells on its own side
    // of its cuts, whatever the pixels at the cut say.
    actionAt({ uv: [u], face, piece: [a, b] }) {
      const cells = carried[face];
      if (!cells) return null;
      const first = Math.max(cells.from, Math.floor(inCells(a, columns)));
      const last = Math.min(cells.to, Math.ceil(inCells(b, columns))) - 1;
      const column = Math.min(
        Math.max(Math.floor(inCells(u, columns)), first),
        last,
      );
      return actions.get(cells.row)?.get(left + column) ?? null;
    },
  };
}

function prepare<K extends string>(doc: Document, host: Fitted<K>) {
  const {
    fit,
    geometry: { cellPx, originPx },
  } = host;
  if (
    !cellPx.every((n) => Number.isFinite(n) && n > 0) ||
    !originPx.every(Number.isFinite)
  )
    throw new MotionError("Invalid cell size or origin");
  const placements = new Map<K, Member<Placement>>();
  for (const [key, patches] of partition(fit))
    placements.set(
      key,
      patches.length
        ? { status: "fitted", sheet: sheet(doc, key, patches, host) }
        : { status: "clipped" },
    );
  return placements;
}

export function rich<K extends string>(
  root: HTMLElement,
  commits: Reading<RichCommit<K>>,
  clock?: Clock,
): Layout<K> {
  const view = root.ownerDocument.defaultView;
  if (!view) throw new MotionError("The motion root needs a browser window");
  return {
    root,
    clock: clock ?? displayClock(view),
    [fitted]: {
      get() {
        const commit = commits.get();
        if (commit.state !== "ready") return commit;
        const { selection, revision } = commit;
        if (selection === null) return { state: "retired", revision };
        return {
          state: "ready",
          selection,
          revision,
          prepare: () => prepare(root.ownerDocument, commit),
        };
      },
      subscribe: (refresh) => commits.subscribe(refresh),
    },
  };
}
