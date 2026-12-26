// The one record describing the segment a template is being evaluated for.
//
// [LAW:one-source-of-truth] Several template features need to know something
// about the enclosing segment — `{{ menu }}` derives its identity from the
// segment's name, `{{ color }}` must read the segment's own (transposed)
// palette, `{{ bgOf }}` must read the segment's own resolved background. Each
// of those could have carried its own published "current segment" pointer, and
// then two features could disagree about which segment is current. One record,
// one publisher, one clock.
//
// [LAW:no-ambient-temporal-coupling] This is *published state*, not ambient
// context: the render walk sets it before evaluating a segment's templates and
// clears it after, and nothing else writes it. The phase structure within a
// segment is likewise state rather than luck — `bg` is genuinely undefined
// while the `bg:` template is itself being evaluated, because at that moment
// the background is the thing being computed. Readers get a message naming the
// phase instead of a plausible-looking wrong color.

import type { WebMotion } from "../bar-window/motion.js";
import type {
  ColorDepth,
  ColorRgba,
  Palette,
  RichText,
} from "@promptctl/rich-js";
import type { Disclosure } from "../themes/decor.js";
import type { PlacementIdentity } from "../config/placement-identity.js";

export interface ActiveSegment {
  motion?: WebMotion;
  /**
   * The placement's identity: `{{ menu }}` files its state under it, so two
   * placements of one segment open their menus independently. Its segment is
   * the declared name messages point at.
   */
  readonly placement: PlacementIdentity;
  /**
   * The disclosure this segment would open: the vocabulary hue its address
   * was dealt, at its band depth. A `{{ menu }}`'s body colours its option
   * cells as items of THIS band, and the walk draws the segment itself as the
   * band's trigger when the body is open — one record, so the trigger and the
   * items it opens cannot be coloured from two different hues.
   */
  readonly disclosure: Disclosure;
  /**
   * The palette this segment's colors resolve from, after applying its
   * displayed theme and palette style.
   *
   * Template bodies read colors through THIS, not through a palette captured
   * when the config was loaded — otherwise `{{ color "primary" }}` inside a
   * segment paints from a different palette than the cell it sits in.
   */
  readonly palette: Palette;
  /**
   * The decoration the segment's region dealt it — the vocabulary tint on the
   * bar, the band item on a band. Known before any of the segment's templates
   * run, so `{{ tint }}` is available in `bg:` itself: a threshold's calm arm
   * names the decoration rather than a fixed role, and neighbouring calm cells
   * differ as every other decorated cell does.
   */
  readonly tint: ColorRgba;
  /**
   * The text the decoration pairs with `tint`: an unauthored `fg:` on a cell
   * that wears its tint — decorated, or a threshold resting on its calm arm —
   * is this; on any other background it is chosen for that background.
   */
  readonly text: ColorRgba;
  /**
   * The segment's resolved background, once known: the authored `bg:`, else
   * the tint its address was dealt.
   *
   * Undefined during evaluation of the segment's own `bg:` template — the
   * ordering is bg, then fg, then body, and a background cannot be an input to
   * computing itself.
   */
  bg: ColorRgba | undefined;
  /**
   * The rows this segment's open `{{ menu }}`s and `{{ picker }}`s drop below
   * its row, in the order the template evaluated them. A menu appends here and
   * the walk reads the list when the segment exits. Evaluating a `{{ menu }}`
   * IS placing it — whatever the template then does with the glyph — so a menu
   * that should not show is gated by not calling it
   * (`{{ if … }}{{ menu … }}{{ end }}`).
   *
   * [LAW:types-are-the-program] The body travels on this declared record, not
   * on the glyph the menu returns: a template function's result is handed to
   * whatever wraps it (`fg`, `bg`, `bold`, `link`, `style`), which returns a
   * new RichText, so anything riding the glyph outside its type is lost there.
   */
  readonly drops: Drop[];
  /**
   * The real bar/disclosure placement ID that owns any `view` action evaluated
   * here, or `null` when detached (e.g. an unplaced `view` panel evaluating a
   * link to another `view` panel). Defaults to `placement.id` for real placements.
   */
  readonly panelTrigger: string | null;
}

/**
 * One row an open `{{ menu }}` or `{{ picker }}` drops, with the key of the one
 * that dropped it: a menu's state key, a picker's page cursor. The key is what
 * tells its row from another menu's, however many are open: a row named by its
 * place among the drops would be renamed by a menu opening or closing before it.
 */
export interface Drop {
  readonly key: string;
  readonly body: RichText;
}

/** The published pointer. Null between segments. */
export interface ActiveSegmentRef {
  current: ActiveSegment | null;
  /**
   * The depth this render draws at — every text colour chosen for a segment
   * (its own, its band's, its picker's) is floored on the colours the terminal
   * will actually draw. A reader of the registry's one clock
   * (`SourceRegistry.drawnAt`), never a copy of it.
   */
  readonly drawnAt: () => ColorDepth;
}

export function createActiveSegmentRef(
  drawnAt: () => ColorDepth,
): ActiveSegmentRef {
  return { current: null, drawnAt };
}

/**
 * Publish a fresh record for the segment about to evaluate and return it. Its
 * background is unknown and its drop list empty: both fill in as the
 * segment's templates run.
 */
export function openSegment(
  ref: ActiveSegmentRef,
  placement: PlacementIdentity,
  palette: Palette,
  disclosure: Disclosure,
  tint: ColorRgba,
  text: ColorRgba,
  panelTrigger: string | null = placement.id,
): ActiveSegment {
  const active: ActiveSegment = {
    placement,
    palette,
    disclosure,
    tint,
    text,
    bg: undefined,
    drops: [],
    panelTrigger,
  };
  ref.current = active;
  return active;
}

/** What a segment's record says of it before any of its templates run. */
export type SegmentPlace = Omit<
  ActiveSegment,
  "bg" | "drops" | "panelTrigger"
> & {
  readonly panelTrigger?: string | null;
};

/**
 * Run `run` with a fresh record for `place` published, and put back whatever
 * was published before, on every exit, a throw included: publishing and
 * tearing down are one call, so a template that throws leaves no record
 * behind, and a segment's part evaluated while another's runs (a layout a
 * template lays out) leaves that one's in place.
 * [LAW:no-ambient-temporal-coupling]
 */
export function inSegment<T>(
  ref: ActiveSegmentRef,
  place: SegmentPlace,
  run: (active: ActiveSegment) => T,
): T {
  return publishing(ref, () =>
    run(
      openSegment(
        ref,
        place.placement,
        place.palette,
        place.disclosure,
        place.tint,
        place.text,
        place.panelTrigger === undefined
          ? place.placement.id
          : place.panelTrigger,
      ),
    ),
  );
}

/**
 * Run `run` with no segment published — a gate, which the walk evaluates
 * between segments — and put back whatever was, so its answer is the same
 * whichever segment's template first asks it (a layout a template lays out).
 * [LAW:no-ambient-temporal-coupling]
 */
export function outsideSegments<T>(ref: ActiveSegmentRef, run: () => T): T {
  return publishing(ref, () => {
    ref.current = null;
    return run();
  });
}

function publishing<T>(ref: ActiveSegmentRef, run: () => T): T {
  const prior = ref.current;
  try {
    return run();
  } finally {
    ref.current = prior;
  }
}

/**
 * Read the active segment, or fail with a message that says *why* nothing is
 * active rather than what is missing.
 *
 * [LAW:no-defensive-null-guards] Null here is never a state to route around —
 * it means a segment-scoped template function fired outside a segment render,
 * which is either a wiring bug or an author using the function somewhere it
 * cannot mean anything (a variable template, a node `when`). Both need to be
 * seen, and in cc-candybar a thrown template error surfaces as a visible ⚠
 * cell. [LAW:no-silent-failure]
 */
export function requireActiveSegment(
  ref: ActiveSegmentRef,
  spelling: string,
): ActiveSegment {
  const active = ref.current;
  if (active === null) {
    throw new Error(
      `${spelling} is only available inside a segment's templates — ` +
        `there is no active segment here. Segment-scoped functions cannot be ` +
        `used in variable declarations or layout-node "when" predicates, ` +
        `which are evaluated outside any segment.`,
    );
  }
  return active;
}
