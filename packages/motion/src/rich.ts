import {
  ColorDepth,
  ColorSpec,
  type TerminalColors,
  Segment,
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
  type Stamp,
  type Region,
  type Triangle,
} from "./layout.js";

import { rectangle } from "./geometry.js";

export interface Geometry {
  readonly cellPx: Vec;
  readonly originPx: Vec;
}
interface Fitted<K> {
  readonly fit: FlexStripFit<K>;
  readonly geometry: Geometry;
  readonly action: ActionAt<K>;
  readonly terminal?: TerminalColors;
}

export type RichCommit<K> =
  | { readonly state: "pending" }
  | {
      readonly state: "failed";
      readonly revision: number;
      readonly error: Error;
    }
  | (Stamp & { readonly state: "ready" } & Fitted<K>);

function inscribe(
  ctx: CanvasRenderingContext2D,
  segment: Segment,
  start: number,
  [cw, ch]: Vec,
  terminal: TerminalColors | undefined,
) {
  const style = segment.style;
  const { bold, italic, reverse, ...unsupported } = style?.attributes ?? {};
  if (
    segment.isControl ||
    style?.caret ||
    style?.link ||
    Object.values(unsupported).some(Boolean)
  )
    throw new MotionError("Unsupported terminal decoration or control");

  const ink = style?.color ?? ColorSpec.default();
  const ground = style?.bgcolor ?? ColorSpec.default();
  // [LAW:one-source-of-truth] A terminal's default colours belong to the
  // host. A palette fallback could make a live label disappear on pickup.
  if (!terminal && (ink.isDefault || ground.isDefault))
    throw new MotionError("Supply the terminal theme for default colours");
  const foreground = ink.getTruecolor(terminal);
  const background = ground.getTruecolor(terminal, false);
  if (foreground.alpha !== 1 || background.alpha !== 1)
    throw new MotionError("The control requires opaque colours");
  const x = start * cw;
  const width = segment.cellLength * cw;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, 0, width, ch);
  ctx.clip();
  ctx.fillStyle = (reverse ? foreground : background).rgb;
  ctx.fillRect(x, 0, width, ch);
  ctx.fillStyle = (reverse ? background : foreground).rgb;
  // One terminal row leaves room for descenders.
  ctx.font = `${italic ? "italic " : ""}${bold ? "bold " : ""}${ch * 0.78}px monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  let column = start;
  for (const glyph of graphemes(segment.text)) {
    // [LAW:one-source-of-truth] RichJS supplies advances. One glyph can cover
    // two cells and survive a physical cut through its middle.
    const advance = cellLen(glyph);
    ctx.fillText(glyph, (column + advance / 2) * cw, ch / 2, advance * cw);
    column += advance;
  }
  ctx.restore();
  if (column !== start + segment.cellLength)
    throw new MotionError("Glyph advances do not match the fitted cells");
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
        part.left !== null &&
        part.right !== null
      ) {
        const mid = (start + end) / 2;
        give(part.left, "divider", start, mid);
        give(part.right, "divider", mid, end);
      } else throw new MotionError("Unsupported separator " + segment.text);
    }
  return members;
}

function sheet<K>(
  doc: Document,
  key: K,
  patches: Patch[],
  host: Fitted<K>,
  rows: Segment[][],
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
  const height = (Math.max(...patches.map((p) => p.row)) + 1 - top) * ch;
  const width = columns * cw;
  const ink = doc.createElement("canvas");
  // Keep diagonal edges and rotated strokes sharp without changing mass.
  ink.width = Math.ceil(2 * width);
  ink.height = Math.ceil(2 * height);
  const ctx = ink.getContext("2d", { alpha: false });
  if (!ctx) throw new MotionError("Cannot draw control ink");
  ctx.scale(ink.width / width, ink.height / height);
  // A change of text style can split a run without moving any material.
  // The fitted body spans define the footprint independently of the ink.
  const spans = fit.spansByKey.get(key)!;
  const triangles: Triangle[] = spans.flatMap(({ row, start, end }) =>
    rectangle((start - left) * cw, (row - top) * ch, (end - start) * cw, ch),
  );
  const actions = new Map<number, Map<number, Region>>();
  let generation: number | null = null;
  for (const patch of patches) {
    const { row, start, end, segment, part } = patch;
    const x = (start - left) * cw,
      y = (row - top) * ch,
      w = (end - start) * cw;
    if (part === "tip" || part === "notch") {
      const style = segment.style;
      const colours = style?.drawnColors(ColorDepth.TRUECOLOR);
      const front = (part === "tip") !== Boolean(style?.reverse);
      const colour = front ? colours?.color : colours?.bgcolor;
      if ((!colour || colour.isDefault) && !terminal)
        throw new MotionError("Supply the terminal theme for default colours");
      const paint = (colour ?? ColorSpec.default()).getTruecolor(
        terminal,
        front,
      );
      if (paint.alpha !== 1)
        throw new MotionError("A join requires opaque colours");
      ctx.fillStyle = paint.rgb;
      ctx.fillRect(x, y, w, ch);
      const a: Vec = [x, y],
        b: Vec = [x + w, y],
        c: Vec = [x + w, y + ch / 2],
        d: Vec = [x + w, y + ch],
        e: Vec = [x, y + ch];
      if (part === "tip") triangles.push([a, c, e]);
      else triangles.push([a, b, c], [c, d, e]);
      continue;
    }
    if (part === "divider") triangles.push(...rectangle(x, y, w, ch));
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.rect(0, 0, w, ch);
    ctx.clip();
    inscribe(ctx, segment, patch.offset, cellPx, terminal);
    ctx.restore();
    if (part !== "body") continue;
    let cells = actions.get(row);
    if (!cells) actions.set(row, (cells = new Map()));
    const origin = spans.find((span) => span.row === row)!.start;
    for (let col = start; col < end; col++) {
      const owner = fit.partAt(Segment.anchorAt(rows, col, row));
      if (owner?.kind !== "body" || owner.key !== key)
        throw new MotionError("A body lost its fitted anchor");
      const binding = action(key, row, col);
      if (!binding) continue;
      const next = binding.generation;
      if (generation !== null && next !== generation)
        throw new MotionError("Expected one action generation per control");
      generation = next;
      cells.set(col, {
        row: row - top,
        cell: col - origin,
        activate: binding.activate.bind(binding),
      });
    }
  }
  return {
    originPx: [originPx[0] + left * cw, originPx[1] + top * ch],
    sizePx: [width, height],
    ink,
    triangles,
    generation,
    actionAt: (u, v) =>
      actions
        .get(top + Math.floor((v * height) / ch))
        ?.get(Math.floor(left + u * columns)) ?? null,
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
  const rows = fit.lines.map((line) => line.map((run) => run.segment));
  const placements = new Map<K, Placement | null>();
  for (const [key, patches] of partition(fit))
    placements.set(
      key,
      patches.length ? sheet(doc, key, patches, host, rows) : null,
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
    clock: clock ?? view,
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
