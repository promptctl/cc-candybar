import {
  ColorSpec,
  Segment,
  cellLen,
  graphemes,
  type FlexStripFit,
} from "@promptctl/rich-js";
import {
  MotionError,
  type Action,
  type ActionAt,
  type Clock,
  type Reading,
  type Vec,
} from "./contract.js";
import type { Commit, Layout, Placement } from "./layout.js";

export interface Geometry {
  cellPx: Vec;
  originPx: Vec;
}
interface Fitted<K> {
  fit: FlexStripFit<K>;
  geometry: Geometry;
  action: ActionAt<K>;
}
export type RichCommit<K> = Commit<Fitted<K>>;

function inscribe(
  ctx: CanvasRenderingContext2D,
  segment: Segment,
  start: number,
  [cw, ch]: Vec,
) {
  const style = segment.style;
  if (
    segment.isControl ||
    style?.blink ||
    style?.rapidBlink ||
    style?.conceal ||
    style?.dim ||
    style?.frame ||
    style?.encircle ||
    style?.overline ||
    style?.strike ||
    style?.underline
  )
    throw new MotionError("Unsupported terminal decoration or control");
  const foreground = (style?.color ?? ColorSpec.default()).getTruecolor();
  const background = (style?.bgcolor ?? ColorSpec.default()).getTruecolor(
    undefined,
    false,
  );
  if (foreground.alpha !== 1 || background.alpha !== 1)
    throw new MotionError("The control requires opaque colours");
  const x = start * cw;
  const width = segment.cellLength * cw;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, 0, width, ch);
  ctx.clip();
  ctx.fillStyle = (style?.reverse ? foreground : background).rgb;
  ctx.fillRect(x, 0, width, ch);
  ctx.fillStyle = (style?.reverse ? background : foreground).rgb;
  ctx.font = `${style?.italic ? "italic " : ""}${style?.bold ? "bold " : ""}${ch * 0.78}px monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  let cursor = x;
  for (const glyph of graphemes(segment.text)) {
    // [LAW:one-source-of-truth] RichJS supplies advances. One glyph can cover
    // two cells and survive a physical cut through its middle.
    const advance = cellLen(glyph) * cw;
    ctx.fillText(glyph, cursor + advance / 2, ch / 2, advance);
    cursor += advance;
  }
  ctx.restore();
}

function prepare<K extends string>(
  doc: Document,
  { fit, geometry, action }: Fitted<K>,
): Placement<K> | null {
  const { cellPx, originPx } = geometry;
  if (
    !cellPx.every((n) => Number.isFinite(n) && n > 0) ||
    !originPx.every(Number.isFinite)
  )
    throw new MotionError("Invalid cell size or origin");
  const entries = [...fit.spansByKey];
  if (entries.length === 0) return null;
  const [key, spans] = entries[0]!;
  if (
    entries.length !== 1 ||
    fit.lines.length > 1 ||
    fit.lines.some((line) => line.some((r) => r.part.kind === "join"))
  )
    throw new MotionError(
      "Expected one rectangular control without separators",
    );
  if (spans.length === 0) return null;
  const start = spans[0]!.start;
  const columns = spans[spans.length - 1]!.end - start;
  const [cw, ch] = cellPx;
  const width = columns * cw;
  const ink = doc.createElement("canvas");
  ink.width = Math.ceil(2 * width);
  ink.height = Math.ceil(2 * ch);
  const ctx = ink.getContext("2d", { alpha: false });
  if (!ctx) throw new MotionError("Cannot draw control ink");
  ctx.scale(ink.width / width, ink.height / ch);
  for (const run of fit.lines[0]!) {
    if (run.part.kind === "body")
      inscribe(ctx, run.segment, run.start - start, cellPx);
  }
  const rows = fit.lines.map((line) => line.map((run) => run.segment));
  const actions: Array<Action | null> = [];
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
      actions.push({ generation, activate });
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
  clock: Clock = root.ownerDocument.defaultView!,
): Layout<K> {
  return {
    root,
    clock,
    commits: {
      get() {
        const commit = commits.get();
        if (commit.state !== "ready") return commit;
        const { selection, revision } = commit;
        return {
          state: "ready",
          selection,
          revision,
          prepare: () =>
            selection === null ? null : prepare(root.ownerDocument, commit),
        };
      },
      subscribe: (refresh) => commits.subscribe(refresh),
    },
  };
}
