import {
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
} from "./layout.js";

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

function prepare<K extends string>(
  doc: Document,
  { fit, geometry, action, terminal }: Fitted<K>,
): Placement<K> {
  const { cellPx, originPx } = geometry;
  if (
    !cellPx.every((n) => Number.isFinite(n) && n > 0) ||
    !originPx.every(Number.isFinite)
  )
    throw new MotionError("Invalid cell size or origin");
  const entries = [...fit.spansByKey].filter(([, spans]) => spans.length > 0);
  if (!entries.length)
    throw new MotionError("The selected control has no fitted cells");
  const [key, spans] = entries[0]!;
  if (
    entries.length !== 1 ||
    fit.lines.length > 1 ||
    fit.lines.some((line) => line.some((r) => r.part.kind === "join"))
  )
    throw new MotionError(
      "Expected one rectangular control without separators",
    );
  const start = spans[0]!.start;
  const columns = spans[spans.length - 1]!.end - start;
  const [cw, ch] = cellPx;
  const width = columns * cw;
  const ink = doc.createElement("canvas");
  // Two texels per CSS pixel keep rotated strokes
  // legible without changing advances, hit regions or mass.
  ink.width = Math.ceil(2 * width);
  ink.height = Math.ceil(2 * ch);
  const ctx = ink.getContext("2d", { alpha: false });
  if (!ctx) throw new MotionError("Cannot draw control ink");
  ctx.scale(ink.width / width, ink.height / ch);
  for (const run of fit.lines[0]!) {
    if (run.part.kind === "body")
      inscribe(ctx, run.segment, run.start - start, cellPx, terminal);
  }
  const rows = fit.lines.map((line) => line.map((run) => run.segment));
  const actions: Array<Region | null> = [];
  let generation: number | null = null;
  for (let col = start; col < start + columns; col++) {
    const owner = fit.partAt(Segment.anchorAt(rows, col, 0));
    if (owner?.kind !== "body" || owner.key !== key)
      throw new MotionError("A body does not cover its fitted rectangle");
    const binding = action(owner.key, 0, col);
    if (binding) {
      const next = binding.generation;
      if (
        !Number.isSafeInteger(next) ||
        next < 0 ||
        (generation !== null && generation !== next)
      )
        throw new MotionError(
          "Expected one nonnegative action generation per control",
        );
      generation = next;
      const activate = binding.activate.bind(binding);
      actions.push({ cell: col - start, activate });
    } else actions.push(null);
  }
  return {
    key,
    originPx: [originPx[0] + start * cw, originPx[1]],
    sizePx: [width, ch],
    ink,
    generation,
    actionAt: (u) => actions[Math.floor(u * columns)] ?? null,
  };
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
