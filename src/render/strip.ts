import {
  Strip,
  RichText,
  Style,
  CellSeparator,
  SEPARATOR_STYLES,
  FlexStrip,
  Group,
  Segment,
  render,
  explicitOutputTarget,
  type Separator,
  type SeamForm,
  type Renderable,
} from "@promptctl/rich-js";
import {
  type PlacementEndcaps,
  FOLLOW_BAR,
  FACING_ENDS,
  type ColorCompatibility,
  type Endcaps,
  type Endcap,
} from "../themes/policy.js";
import { drawingValidity } from "./frame-validity.js";
import { SpinnerStrip } from "./spinner.js";
import { RENDER_THEME } from "./rich-theme.js";
import { STILL, type RowMotion } from "./effect.js";
import { encodeAnsi, plainOf, runLines, type Run } from "./frame.js";

// rich-js `renderToString`'s width when it is handed none: what an unbounded
// Strip is drawn at, so a row drawn here is the bytes it always was.
const UNBOUNDED_DRAW_WIDTH = 80;

// The identity rich-js's `HostFrame.host` asks for: what drew a frame, with
// nothing on it to read, so the frame's `time` is the only time in it.
const ROW_HOST = {};

// [LAW:types-are-the-program] A drawn row: its lines of runs, one for a row
// that fit and several for one FlexStrip wrapped, and the moment, in wall
// seconds, at which something on it next changes without new data — a looping
// effect, a transition in flight, the closing flash, a template's `frames` —
// or Infinity when nothing will. Read off what was drawn (rich-js
// `Segment.validUntil`, and the holds the render was told) rather than
// inferred from what the config asked for, so motion a template draws counts
// exactly as an effect does. Every animation on a row is drawn on the host
// clock (`FrameClock`), so its cells, whatever drew them, say one time.
export interface DrawnRow {
  readonly lines: ReadonlyArray<readonly Run[]>;
  readonly nextChange: number;
  readonly layoutUntil?: () => number;
  readonly resample?: (at: number) => DrawnRow;
}

// [LAW:single-enforcer] Every renderable this module serializes is drawn here,
// with `RENDER_THEME` — the theme the cell splitter resolves a fragment's style
// through before the render — so the two agree by construction rather than by
// each call site remembering the option. The segments are drawn once and read
// twice: as lines of runs, and asked when they next change. A row drawn under
// motion is drawn for its frame's `time`, the one moment rich-js hands every
// animation placed in it; a still row is drawn for none.
// [LAW:one-source-of-truth] rich-js's hold of a frame is its cells' holds and
// the holds it was told that no cell carries (`RenderOptions.onValidity`), so the
// row's next change is the soonest of both.
interface StripRenderOptions {
  readonly colorSystem: ColorCompatibility | null;
  readonly width?: number;
  readonly time?: number;
}

function drawSegments(renderable: Renderable, options: StripRenderOptions) {
  const destination = explicitOutputTarget(options.colorSystem);
  const { time } = options;
  const validity = drawingValidity();
  const segments = [
    ...render(renderable, {
      maxWidth: options.width ?? UNBOUNDED_DRAW_WIDTH,
      isTerminal: false,
      asciiOnly: false,
      theme: RENDER_THEME,
      colorSystem: destination.colorSystem,
      ...(time === undefined ? {} : { frame: { time, host: ROW_HOST } }),
      // [LAW:no-silent-failure] rich-js would draw a style it cannot resolve
      // as no style at all; a name the theme lacks is a broken config, so it
      // throws here exactly as the cell splitter throws on it.
      ...validity.options,
    }),
  ];
  return {
    segments,
    colorSystem: destination.colorSystem,
    nextChange: validity.deadline(segments),
  };
}

function draw(
  renderable: Renderable,
  options: StripRenderOptions,
  convert?: Parameters<typeof runLines>[2],
): DrawnRow {
  const { segments, nextChange, colorSystem } = drawSegments(
    renderable,
    options,
  );
  return { lines: runLines(segments, colorSystem, convert), nextChange };
}

// [LAW:one-source-of-truth] `Endcaps`/`ColorCompatibility` and their value lists live
// in themes/policy.ts (the render-identifier policy module, importable by the
// option-source machinery without a render→template-engine cycle). Re-exported
// here so render-layer consumers can keep importing them from the strip module.
export type { ColorCompatibility, Endcaps };

// [LAW:one-source-of-truth] Raw terminal cols we assume when the wire
// didn't give us one (no COLUMNS and no TTY on the client's stderr). RAW — not
// post-reserve — so the agent's gutter applies uniformly across wire and
// fallback paths (callers thread this through applyStatuslineReserve from
// src/utils/terminal-width).
export const DEFAULT_TERMINAL_WIDTH = 120;

export interface BuildLineOptions {
  endcaps: Endcaps;
  // [LAW:types-are-the-program] Narrower than rich-js's colour-system names on
  // purpose: the four explicit depths only. "auto"/null never reach a render —
  // the daemon is detached, so env detection would read the wrong terminal;
  // the loader rejects "auto" at the trust boundary (see COLOR_COMPATIBILITIES
  // in themes/policy.ts), and every construction site states a resolved depth.
  colorCompatibility: ColorCompatibility;
  separator?: string;
  // [LAW:types-are-the-program] Every render carries a width. Required (not
  // optional) so callers cannot silently drop the wire's value.
  // [LAW:one-source-of-truth] Width is a FACT (usable cells) feeding two
  // consumers — FlexStrip's wrap limit AND the picker's pagination
  // (`term.cols`). It stays finite even when wrapping is off; `wrap` below is
  // the separate POLICY of whether rows may soft-break at that width.
  width: number;
  // [LAW:types-are-the-program] Required for the same reason as width: the
  // wrap decision (globals.autoWrap, default on) must reach every render
  // explicitly — encoding "no wrap" as width=Infinity would corrupt the
  // picker's pagination, which reads the same width value.
  wrap: boolean;
  // [LAW:one-source-of-truth] Spaces inside each segment cell per side
  // (globals.padding, default 1 — the legacy display.padding, intra-cell,
  // not rich-js FlexStrip's inter-item gap). Required so every construction
  // site states the resolved value; the cell builders derive from it and
  // never re-default.
  padding: number;
}

// Plain drawn with an authored separator (globals.default_separator): the
// bundled plain shape with the separator as its one glyph, drawn as written.
// rich-js builds a joiner's ascii form up front and refuses a non-ASCII glyph
// in it; the bar never draws that form, so plain's own fills the slot.
// Memoised per separator, so a render does not re-parse it.
const separatorJoiners = new Map<string, CellSeparator>();
function plainWith(separator: string): CellSeparator {
  const known = separatorJoiners.get(separator);
  if (known !== undefined) return known;
  const withGlyph = (form: SeamForm): SeamForm => {
    // [LAW:types-are-the-program] A cap standing in the seam's place is drawn
    // as the caps it names; only a join cell carries the authored glyph.
    const seam = form.seam.map((cell) =>
      "cap" in cell ? cell : { ...cell, glyph: separator },
    );
    return { seam };
  };
  const { seam, caps } = SEPARATOR_STYLES.plain;
  const joiner = new CellSeparator(
    {
      glyph: withGlyph(seam.glyph),
      ascii: seam.ascii,
    },
    caps,
  );
  separatorJoiners.set(separator, joiner);
  return joiner;
}

// [LAW:dataflow-not-control-flow] The joiner is a lookup: rich-js's `SEPARATOR_STYLES`
// holds every one by the name `Endcaps` admits, so there is no arm per shape
// to keep in step with the list. Plain alone reads the authored separator,
// which is user data.
function pickJoiner(endcaps: Endcaps, separator?: string): CellSeparator {
  return endcaps === "plain" && separator !== undefined
    ? plainWith(separator)
    : SEPARATOR_STYLES[endcaps];
}

type StripShape = Pick<BuildLineOptions, "endcaps" | "separator">;

// [LAW:one-source-of-truth] Matching ends share the catalogue join. A mixed
// join draws the outgoing tail and incoming lead with their respective colours.
const facing = { seam: [{ cap: "tail" }, { cap: "lead" }] } as const;
const pairs = new WeakMap<
  CellSeparator,
  WeakMap<CellSeparator, CellSeparator>
>();
function facingEnds(a: CellSeparator, b: CellSeparator): CellSeparator {
  if (a === b) return a;
  let ends = pairs.get(a);
  if (!ends) pairs.set(a, (ends = new WeakMap()));
  let mixed = ends.get(b);
  if (!mixed) {
    mixed = new CellSeparator(
      { glyph: facing, ascii: facing },
      {
        glyph: { tail: a.caps.glyph.tail, lead: b.caps.glyph.lead },
        ascii: { tail: a.caps.ascii.tail, lead: b.caps.ascii.lead },
      },
    );
    ends.set(b, mixed);
  }
  return mixed;
}
function shapeOf(end: Endcap, options: StripShape): CellSeparator {
  return pickJoiner(
    end === FOLLOW_BAR ? options.endcaps : end,
    options.separator,
  );
}
export interface Placed<P extends PlacementEndcaps = PlacementEndcaps> {
  readonly placement: P;
  readonly breakBefore?: boolean;
  readonly owner: RichText;
}
// [LAW:one-source-of-truth] The outgoing placement holds one shape for
// both faces of an interior boundary. Its default honours the authored ends.
function interiorJoin(
  left: PlacementEndcaps,
  right: PlacementEndcaps,
  options: StripShape,
): CellSeparator {
  const shape = left.seam ?? FACING_ENDS;
  return shape === FACING_ENDS
    ? facingEnds(
        shapeOf(left.rightEndcap, options),
        shapeOf(right.leftEndcap, options),
      )
    : pickJoiner(shape, options.separator);
}

function boundaryShape(
  left: Placed | null,
  right: Placed | null,
  options: StripShape,
): CellSeparator {
  if (left === null) return shapeOf(right!.placement.leftEndcap, options);
  if (right === null) return shapeOf(left.placement.rightEndcap, options);
  return interiorJoin(left.placement, right.placement, options);
}

function rowJoiner(items: readonly Placed[], options: StripShape): Separator {
  const bar = pickJoiner(options.endcaps, options.separator);
  if (
    items.every(
      ({ placement: p }) =>
        p.leftEndcap === FOLLOW_BAR &&
        p.rightEndcap === FOLLOW_BAR &&
        (p.seam ?? FACING_ENDS) === FACING_ENDS,
    )
  )
    return bar;
  return {
    join(left, right, ctx) {
      // FlexStrip supplies original item indices across wraps. Only a
      // physical edge uses an endcap; an interior join sees both neighbours.
      const joiner = boundaryShape(
        left === null ? null : items[ctx.index - 1]!,
        right === null ? null : items[ctx.index]!,
        options,
      );
      return joiner.join(left, right, ctx);
    },
  };
}

// [LAW:single-enforcer] Strip geometry has one owner — this module builds every
// joiner (pickJoiner), so it alone measures what a styled row costs beyond its
// content. Both costs below are MEASURED through the joiner that will draw the
// row rather than declared: a declared table restates rich-js's glyphs (and, for
// plain, its private default separator) and has to be re-synced by hand every
// time a joiner changes. Memoised per joiner shape: a render asks once per shape.
interface Geometry {
  lead: number;
  tail: number;
  seam: number;
}
const geometryMemo = new WeakMap<CellSeparator, Geometry>();
function geometryOf(joiner: CellSeparator): Geometry {
  const known = geometryMemo.get(joiner);
  if (known) return known;
  const cell = (bgcolor: string): RichText =>
    new RichText("x", {
      end: "",
      overflow: "ignore",
      style: new Style({ bgcolor }),
    });
  const l = cell("#101010"),
    r = cell("#202020");
  const geometry = {
    lead: joinWidth(joiner, null, r),
    tail: joinWidth(joiner, l, null),
    seam: joinWidth(joiner, l, r),
  };
  geometryMemo.set(joiner, geometry);
  return geometry;
}

// The columns a row costs beyond its content however many cells it holds: the
// joiner's caps (powerline's lead and tail, capsule's two caps, nothing for
// plain). FlexStrip counts them INSIDE the width it wraps to, so a single
// full-width row's content can occupy only `width - chrome` — a width-fit widget
// (the picker) reserves it so a packed row never wraps.
export function stripChromeCols(options: StripShape): number {
  const { lead, tail } = geometryOf(shapeOf(FOLLOW_BAR, options));
  return lead + tail;
}

// What one MORE cell costs a row beyond its own content: the seam the joiner
// lays between it and its neighbour (powerline's arrow, capsule's facing caps
// and the gap between them, plain's separator text).
export function stripSeamCols(options: StripShape): number {
  return geometryOf(shapeOf(FOLLOW_BAR, options)).seam;
}

function joinWidth(
  joiner: CellSeparator,
  left: RichText | null,
  right: RichText | null,
  colorSystem: ColorCompatibility | null = null,
): number {
  const { segments } = drawSegments(joiner.join(left, right, { index: 1 }), {
    colorSystem,
  });
  return Segment.getLineLength(segments);
}

// A cheap upper bound for deciding whether an item could need folding. Only
// fully painted edges pay both catalogue caps.
export function maxCapBudget(
  ends: PlacementEndcaps,
  options: StripShape,
): number {
  return (
    geometryOf(shapeOf(ends.leftEndcap, options)).lead +
    geometryOf(shapeOf(ends.rightEndcap, options)).tail
  );
}

// [LAW:one-source-of-truth] Measure the same physical boundary that will be
// drawn. A single painted neighbour can turn a multi-column seam into one cap.
function boundaryWidth(
  left: Placed | null,
  right: Placed | null,
  options: BuildLineOptions,
): number {
  return joinWidth(
    boundaryShape(left, right, options),
    left?.owner ?? null,
    right?.owner ?? null,
    options.colorCompatibility,
  );
}

export function capBudget(item: Placed, options: BuildLineOptions): number {
  return (
    boundaryWidth(null, item, options) + boundaryWidth(item, null, options)
  );
}

export function joinAdjustment(
  left: Placed,
  right: Placed,
  options: BuildLineOptions,
): number {
  return (
    boundaryWidth(left, right, options) -
    boundaryWidth(left, null, options) -
    boundaryWidth(null, right, options)
  );
}

// Unicode's three Private Use Areas: the code points no standard font draws,
// where Powerline and Nerd Fonts put their glyphs.
const PRIVATE_USE =
  /[\u{E000}-\u{F8FF}\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/gu;

// The private-use glyphs in a text, each once, in the order written.
export function privateGlyphsIn(text: string): string {
  return [...new Set(text.match(PRIVATE_USE) ?? [])].join("");
}

// The private-use glyphs a row draws — its caps and the seam between two
// cells, each once, in the order drawn: what a terminal needs a Nerd Font (or
// its own built-in glyphs) to show. MEASURED through the joiner that draws the
// row, as its geometry is, so a joiner rich-js adds needs no entry here. Two
// cells reach every part a join draws, because a seam is one form whatever
// the two grounds are.
export function stripPrivateGlyphs(options: StripShape): string {
  const joiner = pickJoiner(options.endcaps, options.separator);
  const cell = (bgcolor: string): RichText =>
    new RichText("x", { end: "", style: new Style({ bgcolor }) });
  const cells = [cell("#101010"), cell("#202020")];
  const { lines } = draw(new Strip(cells, joiner), { colorSystem: null });
  return privateGlyphsIn(plainOf(lines.flat()));
}

// The widest a glyph draws. A row narrower than this holds no glyph at all, so a
// fold stops here rather than at nothing.
export const WIDEST_GLYPH_COLS = 2;

// [LAW:single-enforcer] The width a line breaks at, the one reading of the
// `wrap` policy over the `width` fact: unbounded where a row may not break.
export function lineWidth(
  options: Pick<BuildLineOptions, "wrap" | "width">,
): number {
  return options.wrap ? options.width : Infinity;
}

/**
 * [LAW:single-enforcer] The one place RichText cells become lines of runs.
 * Every render path (DSL RichText[] via the template-engine pipeline, debug
 * per-segment serialization) flows through here. The wrap dispatch lives here too:
 * wrap enabled at a finite width → FlexStrip (rich-js owns the wrap
 * algebra); otherwise → Strip, one unbounded line.
 *
 * [LAW:dataflow-not-control-flow] The dispatch is on values, not on caller
 * branches: `wrap` (the globals.autoWrap policy) gates whether the finite
 * width acts as a break limit. An infinite width has nothing to break at,
 * so it renders unbounded regardless of `wrap`.
 *
 * A row of no cells draws nothing and is still a row: one line of no runs.
 */
export function drawStripCells(
  cells: readonly RichText[],
  options: BuildLineOptions,
  motion: RowMotion = STILL,
  convert?: Parameters<typeof runLines>[2],
): DrawnRow {
  return drawPreparedStrip(
    prepareStrip(cells, options),
    options,
    motion,
    false,
    undefined,
    convert,
  );
}

export function drawPlacedCells(
  items: readonly Placed[],
  options: BuildLineOptions,
  motion: RowMotion = STILL,
): DrawnRow {
  return drawPreparedStrip(preparePlacedStrip(items, options), options, motion);
}

// [LAW:one-source-of-truth] The cached strip and the draw-only strip share this
// constructor, so both use the same placement ends and wrapping policy.
export function preparePlacedStrip(
  items: readonly Placed[],
  options: BuildLineOptions,
): Renderable | null {
  const cells = items.map(({ owner }) => owner);
  const joiner = rowJoiner(items, options);
  if (
    !Number.isFinite(lineWidth(options)) ||
    !items.some((item) => item.breakBefore)
  )
    return makeStrip(cells, options, joiner);

  // [LAW:one-source-of-truth] Preserve the line breaks rich-js chose inside a
  // placement. Its final piece can still share a line with the next placement.
  const strips: FlexStrip[] = [];
  let start = 0;
  for (let end = 1; end <= cells.length; end++) {
    if (end < cells.length && !items[end]!.breakBefore) continue;
    const offset = start;
    const separator: Separator = {
      join: (left, right, { index }) =>
        joiner.join(left, right, { index: offset + index }),
    };
    strips.push(new FlexStrip(cells.slice(start, end), { separator }));
    start = end;
  }
  return SpinnerStrip.place(new Group(...strips), cells);
}

export function prepareStrip(
  cells: readonly RichText[],
  options: BuildLineOptions,
): Renderable | null {
  return makeStrip(
    cells,
    options,
    pickJoiner(options.endcaps, options.separator),
  );
}

function makeStrip(
  cells: readonly RichText[],
  options: BuildLineOptions,
  joiner: Separator,
): Renderable | null {
  if (cells.length === 0) return null;
  const strip = Number.isFinite(lineWidth(options))
    ? new FlexStrip([...cells], { separator: joiner })
    : new Strip([...cells], joiner);
  return SpinnerStrip.place(strip, cells);
}

// Width, color depth and theme are fixed for a prepared scene. Keep the fitted
// segments across spinner steps until their own validity or source changes.
function fitSpinner(strip: SpinnerStrip, options: StripRenderOptions) {
  let fitted:
    | {
        time: number;
        result: ReturnType<typeof drawSegments>;
        current?: () => boolean;
      }
    | undefined;
  const layout = (time: number) => {
    if (
      !fitted ||
      time < fitted.time ||
      time >= fitted.result.nextChange ||
      !fitted.current?.()
    )
      fitted = {
        time,
        result: drawSegments(strip.content, { ...options, time }),
        current: strip.layoutSnapshot(),
      };
    return fitted.result;
  };
  const spinner = new SpinnerStrip({
    layoutSnapshot: () => strip.layoutSnapshot(),
    render(options) {
      const time = options.frame?.time ?? 0;
      const result = layout(time);
      options.onValidity?.({ validFrom: time, validUntil: result.nextChange });
      return result.segments;
    },
  });
  return { spinner, layout };
}

export function drawPreparedStrip(
  strip: Renderable | null,
  options: BuildLineOptions,
  motion: RowMotion,
  retain = false,
  at?: number,
  convert?: Parameters<typeof runLines>[2],
): DrawnRow {
  if (!strip) return { lines: [[]], nextChange: Infinity };
  const drawn = {
    colorSystem: options.colorCompatibility,
    ...(Number.isFinite(lineWidth(options)) ? { width: options.width } : {}),
  };
  // [LAW:single-enforcer] An effect wraps the whole composed strip, here, so a
  // powerline seam's ink — its left cell's fill — moves with that cell. The
  // effect reads the row's width off the frame it draws.
  const fitted =
    retain && strip instanceof SpinnerStrip
      ? fitSpinner(strip, drawn)
      : undefined;
  const source = fitted?.spinner ?? strip;
  const placed = motion.kind === "moving" ? motion.wrap(source) : source;
  const time =
    motion.kind === "moving"
      ? motion.time
      : strip instanceof SpinnerStrip
        ? at
        : undefined;
  const row = draw(placed, { ...drawn, time }, convert);
  // [LAW:single-enforcer] Strip and FlexStrip each end their own last line (a
  // block renderable's contract in rich-js), which `runLines` reads as that
  // line's end, so a row is its lines' content and no more. A strip that drew
  // no line broke that contract, and would drop its row from the frame.
  if (row.lines.length === 0) {
    throw new Error("drawStripCells: rich-js strip drew no line");
  }
  if (retain && time !== undefined)
    return {
      ...row,
      // The underlying strip also carries holds from template fragments.
      // Its validity excludes the continuous effect placed around the strip.
      layoutUntil: () =>
        (fitted?.layout(time) ?? drawSegments(strip, { ...drawn, time }))
          .nextChange,
      resample: (at) => draw(placed, { ...drawn, time: at }, convert),
    };
  return row;
}

// A row's bytes alone, for a caller that draws no motion.
export function renderStripCells(
  cells: readonly RichText[],
  options: BuildLineOptions,
): string {
  return encodeAnsi(
    drawStripCells(cells, options).lines,
    options.colorCompatibility,
  );
}
