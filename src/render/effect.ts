// The effects a session's bar wears, row by row: the bar's selected loops
// (brandon-effects-2gka.d2i), each placement's own selection
// (brandon-effects-2gka.bm1), and the transitions a placement passes through
// as it appears (brandon-effects-2gka.631) and leaves (brandon-effects-2gka.3vt).
//
// rich-js supplies the catalogue effects, layers them on a row and confines
// their paint to selected cells. The session keeps each loop's start and
// origin, the row effects rich-js has already measured, and the previous
// placements a transition compares with or replays as it dissolves.

import { signalChanged, type WebMotion } from "../bar-window/motion.js";
import type { PlacementIdentity } from "../config/placement-identity.js";
import {
  Animation,
  DEFAULT_TERMINAL_THEME,
  Oklch,
  EFFECT_CATALOGUE,
  Effected,
  TerminalTheme,
  Timeline,
  tween,
  confined,
  layered,
  type ColorRgba,
  type Effect,
  type EffectFrame as CellFrame,
  type LoopName,
  type Renderable,
  type RichText,
  type TransitionName,
} from "@promptctl/rich-js";

import {
  EFFECT_FLOOR,
  FOLLOW_BAR,
  effectLoops,
  type EffectName,
  type PlacementEffect,
  type PlacementEndcaps,
} from "../themes/policy.js";
import type { AnimationTime, Instant } from "../utils/instant.js";
import { CLOSING_FLASH, flashBegins } from "../config/menu-timeout.js";
import type {
  Drawing,
  FrameRecord,
  FrameSource,
  Passage,
  Returned,
} from "./frame-memory.js";

// [LAW:types-are-the-program] The placement a laid cell belongs to, its
// `effect` setting and its ground: what a laid cell demands of its row
// (`LaidCell.placement`). Its id keys the clock of the placement's own effect
// and of its fade; its effect is the bar's (`FOLLOW_BAR`) or its own — `none`
// included, a still cell on a moving bar; its ground is what it fades in from.
export interface CellPlacement extends PlacementEndcaps, PlacementIdentity {
  readonly motion?: WebMotion;
  readonly effect: PlacementEffect;
  // [LAW:one-source-of-truth] The placement's palette's `background`
  // (`groundOf`): the stand-in its `bg: "none"` cells' `{{ bgOf }}` answers
  // with for the terminal ground the detached daemon cannot see.
  readonly ground: ColorRgba;
  readonly light?: ColorRgba | undefined;
}

// One item of a row's strip — the strip stamps its cells with the item itself,
// which is how `confined` tells one item's cells from another's — and the
// placement whose cell it is.
export interface RowItem {
  readonly owner: RichText;
  readonly placement: CellPlacement;
}

// What one render asks of its transitions: whether placements pass through
// them at all (globals.transitions), what the frame is drawn from, the record
// of the last frame its surface drew from that same source (`recordFrom`, none
// when the last was drawn from another), how the lines a placement returned
// divide (`Returned`), and how a placement that leaves replays one of its
// rows.
export interface FrameTransitions<Line> {
  readonly transitions: boolean;
  readonly source: FrameSource;
  readonly last: FrameRecord<Line> | null;
  readonly returned: (id: string, lines: readonly Line[]) => Returned<Line>;
  readonly hold: (line: Line) => Line;
}

// [LAW:no-ambient-temporal-coupling] One render's motion: what each placement
// the walk reaches draws, each row's motion, and what the frame leaves, read
// once it is drawn. It becomes what the next frame reads only when the turn
// that drew it keeps it, so a render that throws part-way leaves the last
// drawn frame's in place rather than a half-recorded one.
export interface FrameMotion<Line> {
  // The walk reports each placement with the lines it returned and draws what
  // comes back: those lines — or, while it leaves the bar, the rows it held of
  // its last drawing in place of its own, not drawn again
  // (brandon-effects-2gka.p04: the payload that hides a placement is often one
  // its template errors on), beside the deeper lines it returned.
  readonly placed: (id: string, lines: readonly Line[]) => readonly Line[];
  readonly row: (
    row: RowName,
    kind: RowKind,
    items: readonly RowItem[],
  ) => RowMotion;
  // What the frame leaves the session's motion, and the passages in flight,
  // which go with the surface's record of the frame (`FrameRecord.passages`).
  readonly memory: () => {
    readonly motion: MotionLeft;
    readonly passages: ReadonlyMap<string, Passage> | null;
  };
}

// [LAW:types-are-the-program] What a frame leaves the session's one motion: the
// motion it ran forward, or nothing, from a frame that ran no effect, which
// says only what it wore. The session's motion then stays as the last frame
// that ran it left it: handing back the motion such a frame read would rewind
// a lane's loops whenever it was kept after a lane frame drawn since.
export type MotionLeft =
  | { readonly kind: "ran"; readonly motion: SessionMotion }
  | { readonly kind: "none"; readonly worn: EffectFrame };

// [LAW:one-source-of-truth] The motion a frame that left `left` hands the
// session: the one it ran forward, or none from a frame that ran no effect.
export const handedMotion = (left: MotionLeft): SessionMotion | null =>
  left.kind === "ran" ? left.motion : null;

// [LAW:nothing-unseen] What a frame that left `left` wore, for its render's
// event.
export const wornBy = (left: MotionLeft): EffectFrame =>
  left.kind === "ran" ? left.motion.frame : left.worn;

// [LAW:one-type-per-behavior] What a render draws its motion from: the
// session's effects, or the same clock running none (`withoutEffects`).
export type MotionSource<Line> = Pick<
  SessionEffects<Line>,
  "clockAt" | "motion"
>;

// [LAW:dataflow-not-control-flow] The session's effects, drawn without running
// them: the session's clock, so a template's frames read the instant they
// would, and a motion in which each placement draws what it returned, no row
// moves, nothing fades, dissolves or flashes, and the session's motion is left
// as it stands. Each placement it drew is drawn with nothing in flight, so the
// next frame that runs the effects compares against it.
export const withoutEffects = <Line>(
  effects: MotionSource<Line>,
): MotionSource<Line> => ({
  clockAt: (at, speed) => effects.clockAt(at, speed),
  motion: (_name, clock, given) => ({
    placed: (_id, lines) => lines,
    row: () => STILL,
    memory: () => ({
      motion: {
        kind: "none",
        worn: effectlessFrame(clock.timeline.rate, given.source.revision),
      },
      passages: new Map(),
    }),
  }),
});

// [LAW:types-are-the-program] What one row is drawn under: nothing, or an
// effect made for the row and the frame's instant on the host clock, which
// rich-js hands a placed `Effected` through the frame it is drawn in, and which
// each of its parts' timelines maps to the part's own time. A still row has
// no `Effected` around it at all, so `none` draws exactly the bytes it always
// drew.
export type RowMotion =
  | { readonly kind: "still" }
  | {
      readonly kind: "moving";
      readonly time: number;
      readonly wrap: (strip: Renderable) => Renderable;
    };

export const STILL: RowMotion = { kind: "still" };

// [LAW:types-are-the-program] What a row of the bar is: one of the bar's own,
// or one an open menu added — a disclosure body, a dropped `{{ menu }}` —
// which is what flashes before the menus close.
export type RowKind = "bar" | "menu";

// [LAW:types-are-the-program] The name a row's effect object and noise offset
// are kept under, so what names a row decides whether its motion survives the
// next frame. It follows the placement or menu that laid the row, never where
// the row stands: a line number, a count of lines of one kind or an index among
// siblings shifts when a line lands before the row, and hands every lower row
// its upper neighbour's motion. Only the constructors beside the walk that lays
// the lines make one (src/dsl/node-registry.ts), so no row is named another way.
export type RowName = string & { readonly __rowName: unique symbol };

// [LAW:types-are-the-program] The flash an idle session's menus wear before
// they close on their own (src/config/menu-timeout.ts): none while no idle
// period runs, or the idle period — when it began and how long it lasts — and
// the colours a lit hold draws every cell in: a fill, and the text that reads
// on it.
export type MenuFlash = null | {
  readonly idleSince: Instant;
  readonly timeoutS: number;
  readonly fill: ColorRgba;
  readonly text: ColorRgba;
};

// [LAW:types-are-the-program] Whose effect a part of a row is: the bar's, or
// the placement's of that id. The bar's is a symbol, which no placement id can
// equal — a placement is free to be named `bar`.
const BAR_SCOPE = Symbol("bar");
type Scope = typeof BAR_SCOPE | string;

// A row measures one effect for every distinct selection owner and light.
// Colours contain no slash. The second slash distinguishes placement IDs
// (including an empty ID) from the bar, whatever characters an author used.
const paintKey = (scope: Scope, light?: ColorRgba): string =>
  (light?.hex ?? "") + (scope === BAR_SCOPE ? "/" : "//" + scope);

// [LAW:no-ambient-temporal-coupling] Each loop keeps the instant it began on
// the session clock while other loops join or leave its selection.
interface LoopStart {
  readonly name: LoopName;
  readonly since: AnimationTime;
  readonly origin: Scope;
}

// The selection's name keys the unchanged-frame fast path. selected()
// constructs its ordered starts from that same name when the selection changes.
interface InForce {
  readonly name: EffectName;
  readonly loops: readonly LoopStart[];
}

function selected(
  name: EffectName,
  at: AnimationTime,
  origin: Scope,
  last: InForce | null | undefined,
): InForce {
  if (last?.name === name) return last;
  return {
    name,
    loops: effectLoops(name).map(
      (loop) =>
        last?.loops.find((active) => active.name === loop) ?? {
          name: loop,
          since: at,
          origin,
        },
    ),
  };
}

// A row owns its composite and the individual layers that have measured its
// geometry. selected() returns the same InForce for an unchanged selection and
// retains each surviving LoopStart object across edits. Those references key
// the composite and layer caches, respectively.
interface RowEffect {
  readonly selection: InForce;
  readonly layers: ReadonlyMap<LoopStart, Effect>;
  readonly effect: Effect;
}

// [LAW:types-are-the-program] The host instant of one render and the
// session clock at that instant. Decorative loops, transitions and template
// `frames` use the session rate; the menu timeout runs on the host clock.
// [LAW:one-source-of-truth] Timeline.run maps each part's next change back
// to host time so the row can report its earliest redraw.
export interface FrameClock {
  readonly wall: Instant;
  readonly timeline: Timeline;
}

// The animation time the session's clock reads at the frame's instant.
export const animationAt = (clock: FrameClock): AnimationTime =>
  Timeline.at(clock.timeline, clock.wall) as AnimationTime;

// [LAW:one-source-of-truth] Report the same start times used to draw the
// loops. The phases follow the selection's paint order. A still bar or
// placement has no phases.
interface SelectionFrame {
  readonly effect: EffectName;
  readonly loopTimes: readonly number[];
}

function selectionFrame(
  { name, loops }: InForce,
  at: AnimationTime,
): SelectionFrame {
  return { effect: name, loopTimes: loops.map(({ since }) => at - since) };
}

// A fitted scene has no placement transitions in flight. The session still
// reports the phases shown at this instant when its delivery is accepted.
export function sampledMotion(left: MotionLeft, wall: Instant): MotionLeft {
  if (left.kind === "none" || !left.motion.inForce) return left;
  const { motion } = left;
  const { frame } = motion;
  const at = animationAt({ wall, timeline: motion.anchor });
  return {
    kind: "ran",
    motion: {
      ...motion,
      frame: {
        ...frame,
        ...selectionFrame(left.motion.inForce, at),
        own: frame.own.map(({ placement }) => ({
          placement,
          ...selectionFrame(motion.placements.get(placement)!, at),
        })),
        made: 0,
        reused: frame.made + frame.reused,
        basis: frame.basis === "off" ? "off" : "compared",
        fades: [],
        leaves: [],
      },
    },
  };
}

export interface OwnEffectFrame extends SelectionFrame {
  readonly placement: string;
}

// A placement fading in or dissolving out, on its own clock, as a render's
// event reports it.
export interface PassageFrame {
  readonly placement: string;
  readonly t: number;
}

// [LAW:types-are-the-program] What a render's placements were compared
// against: nothing, because transitions are off; nothing, because there is no
// earlier frame drawn from the same source (the session's first render, or the
// first after a reload or a write to its state — `fresh`); or the last frame
// (`compared`).
export type FadeBasis = "off" | "fresh" | "compared";

// One render's effects, as its event reports them.
export interface EffectFrame extends SelectionFrame {
  // The rate the animation clock ran at for this frame.
  readonly speed: number;
  // Effects made for rows this render, and ones that reused last frame's.
  readonly made: number;
  readonly reused: number;
  // Each placement the render drew wearing its own effect, on its own clock.
  readonly own: readonly OwnEffectFrame[];
  // What the render's placements were compared against, the revision of the
  // session state it was drawn from, each placement fading in, and each one
  // dissolving out.
  readonly basis: FadeBasis;
  readonly revision: number;
  readonly fades: readonly PassageFrame[];
  readonly leaves: readonly PassageFrame[];
}

// A placement the frame drew — for one leaving, what it held of its last
// drawing — and the transition it is passing through, or none.
interface Placed<Line> {
  readonly drawing: Drawing<Line>;
  readonly passage: Passage | null;
}

// Which effect of a row a cell is drawn under, and on which clock.
interface Part {
  readonly light?: ColorRgba | undefined;
  // What the row's made effect is kept under, so every cell following the bar
  // shares one.
  readonly scope: Scope;
  readonly selection: InForce;
  // The items it is confined to, or none: the whole row.
  readonly owners: readonly RichText[] | undefined;
}

type MovingPart = Part & {
  readonly selection: InForce & {
    readonly loops: readonly [LoopStart, ...LoopStart[]];
  };
};
function isMoving(part: Part): part is MovingPart {
  return part.selection.loops.length > 0;
}

// [LAW:one-type-per-behavior] Fold the row's scopes, transitions and closing
// flash into the effect drawn by one Effected. Scopes paint disjoint cells;
// within each scope the selected loops can paint the same cell. Transitions
// veil the resulting colours, and the closing flash paints last.
// [LAW:types-are-the-program] Each part carries its timeline. Animation.all
// reports the soonest change on the host clock, including a menu flash whose
// deadline is independent of the session's animation speed.
interface RowPart {
  readonly timeline: Timeline;
  readonly effect: Effect;
}
function together(parts: readonly RowPart[]): Effect {
  return (drawn) =>
    Animation.map(
      Animation.all(
        parts.map(({ timeline, effect }) =>
          Timeline.run(timeline, effect(drawn)),
        ),
      ),
      (frames): CellFrame =>
        (colors, cell) =>
          frames.reduce((moved, part) => part(moved, cell), colors),
    );
}

// [LAW:one-source-of-truth] The terminal an effect measures and writes against
// is the one rich-js assumes when a terminal names none — the assumption every
// contrast floor in this repo makes, because the detached daemon cannot see the
// client's terminal. `DEFAULT_TERMINAL_THEME` is that terminal's exported face
// (black ground, white text, the VGA sixteen); test/integration/row-effect.test.ts holds it
// to the colours rich-js resolves for an unnamed terminal.
const ASSUMED_TERMINAL = DEFAULT_TERMINAL_THEME;

// [LAW:one-source-of-truth] rich-js veils a fade toward the ground of the
// terminal its frame is drawn on (`Drawn.terminal`), and the daemon cannot see the
// client's: a cell fades in from, and dissolves into, its placement's ground
// (`CellPlacement`). Only the transitions see that ground; every contrast the
// loops measure stays on ASSUMED_TERMINAL.
function fromGround(effect: Effect, ground: ColorRgba): Effect {
  const terminal = new TerminalTheme(
    ground,
    ASSUMED_TERMINAL.foregroundColor,
    ASSUMED_TERMINAL.ansiColors,
    ASSUMED_TERMINAL.palette,
  );
  return (drawn) => effect({ ...drawn, terminal });
}

// [LAW:one-source-of-truth] A loop on a bar measures the ROW — its cells'
// extent places a shimmer's band and spaces sparkle's fireflies — and paints
// only the colours it is confined to. rich-js `confined` also narrows the cells
// it hands the effect, so the bar's effect around a placement at a row's edge
// would be measured on a shorter row and every cell following the bar would
// move by the setting. The narrowing keeps deciding which colours are painted;
// the loop is handed the row's frame.
function paintedOn(effect: Effect, owners: readonly object[]): Effect {
  return (row) => confined(() => effect(row), ...owners)(row);
}

// FNV-1a over a string, as a fraction in [0, 1): where an element sits in an
// effect's noise, so two sessions' bars — and two rows of one bar — do not move
// in lockstep.
function noiseOffset(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash / 0x1_0000_0000;
}

// How far apart in the noise two elements' `z` may land: wide enough that two
// rows of one bar and two sessions' bars are unrelated stretches of it.
const NOISE_DEPTH = 4096;

// [LAW:one-source-of-truth] An idle period's flash (`CLOSING_FLASH`) as one
// animation of what a menu row's cells are drawn in, from the idle period's
// start: dark, as drawn, until the flash `begins` seconds in, then its holds —
// lit, every cell in the flash's fill and text (a cap keeps the terminal's side
// and wears the fill, as it wore the cell it caps), and dark. Held between
// turns, so a host draws a new frame only when one turns — the first lit hold
// included — and never after the last.
function closingFlash(
  fill: ColorRgba,
  text: ColorRgba,
  begins: number,
): Effect {
  const lit: CellFrame = (look, { pair: { terminal } }) => ({
    ...look,
    bg: terminal.bg ? look.bg : fill,
    fg: terminal.fg ? look.fg : terminal.bg ? fill : text,
  });
  const dark: CellFrame = (colors) => colors;
  const holds = CLOSING_FLASH.reduceRight<Animation<CellFrame>>(
    (after, { lit: on, seconds }) =>
      Animation.sequence(Animation.constant(on ? lit : dark), seconds, after),
    Animation.constant(dark),
  );
  const idle = Animation.sequence(Animation.constant(dark), begins, holds);
  return () => idle;
}

// [LAW:one-source-of-truth] Fade a changed reading toward its new
// background. Keep its label visible throughout and stop scheduling at rest.
function readingFade(since: AnimationTime): Passage {
  // Like a placement fade this runs on the configured animation clock.
  const fade = tween(0.28, 0, {
    seconds: 3.6, // 720 ms at the standard 5x pushed speed.
    ease: (p) => 1 - (1 - p) ** 2,
  });
  const rise = Animation.map(fade, (strength): CellFrame => {
    return (look, { pair }) => {
      if (!strength || pair.terminal.bg) return look;
      const bg = Oklch.fromRgba(look.bg);
      const pole = Oklch.fromRgba(look.fg).l < bg.l ? 1 : 0;
      return {
        ...look,
        bg: bg.mix(new Oklch(pole, 0, bg.h), strength).toRgba(),
      };
    };
  });
  return {
    name: "fade",
    since,
    done: (t) => fade.validUntil(t) === Infinity,
    effect: () => rise,
  };
}

// [LAW:types-are-the-program] A session's motion as its last kept frame left
// it: one value a frame reads and returns its successor of. It is the
// session's, not a surface's: every surface of a session animates in phase.
export interface SessionMotion {
  // [LAW:no-ambient-temporal-coupling] The global selection and the session
  // clock reading at which each member became active.
  readonly inForce: InForce | null;
  // [LAW:no-ambient-temporal-coupling] The session's animation timeline as
  // its last drawn frame left it — where the clock stood and the speed it ran
  // at from there: the anchor every later reading is measured from, so a
  // change of speed changes the clock's slope from the frame it lands in and
  // never its reading, so no loop jumps phase. The host clock itself before
  // the session's first frame.
  readonly anchor: Timeline;
  // Placements that followed the moving bar share its InForce by reference.
  // Keeping that membership lets a placement detach with the loops it wore.
  // A placement absent from the last draw has no loops to carry forward.
  readonly placements: ReadonlyMap<string, InForce>;
  // The effects made for the rows the latest frame drew, by row and scope (the
  // bar's, or one placement's), with the loop starts each was made for. Each frame
  // starts an empty map and keeps only what it draws, so a row that stopped
  // being drawn (a menu closed) takes its effects and their settled shares with
  // it.
  readonly made: ReadonlyMap<string, ReadonlyMap<string, RowEffect>>;
  // [LAW:nothing-unseen] What the latest frame wore, for the render's event.
  readonly frame: EffectFrame;
}

// What a frame that ran no effect wore, at `speed`, from the session state at
// `revision`: no loops, nothing made, compared against nothing.
const effectlessFrame = (speed: number, revision: number): EffectFrame => ({
  effect: EFFECT_FLOOR,
  loopTimes: [],
  speed,
  made: 0,
  reused: 0,
  own: [],
  basis: "off",
  revision,
  fades: [],
  leaves: [],
});

const NO_MOTION: SessionMotion = {
  inForce: null,
  anchor: Timeline.play(0),
  placements: new Map(),
  made: new Map(),
  frame: effectlessFrame(1, 0),
};

/**
 * [LAW:no-shared-mutable-globals] One session's effect memory, as one holder
 * sees it. A frame reads it (`clockAt`, `motion`) and returns what it leaves
 * (`memory`). The renderer holds each session's motion beside the frames its
 * clients were delivered (src/renderer/presented-frames.ts) and hands every
 * draw a fresh memory over it; a caller drawing a session's frames itself, a
 * fixture or a test, holds one across them and keeps each frame's through
 * `keep`.
 */
export class SessionEffects<Line> {
  constructor(
    private readonly key: string,
    private kept: SessionMotion = NO_MOTION,
    fallback?: Timeline,
  ) {
    if (kept === NO_MOTION && fallback)
      this.kept = { ...kept, anchor: fallback };
  }

  get timeline(): Timeline {
    return this.kept.anchor;
  }

  // [LAW:one-source-of-truth] A receipt follows the accepted or handed
  // timeline. Only a session with neither starts its clock at the receipt.
  timelineAtReceipt(at: Instant, initialSpeed: () => number): Timeline {
    return this.kept === NO_MOTION
      ? this.clockAt(at, initialSpeed()).timeline
      : this.kept.anchor;
  }

  // The loops drawn and their phases, globally and per placement, and how
  // many row effects reused rich-js's settled shares.
  lastFrame(): EffectFrame {
    return this.kept.frame;
  }

  // The effects this session holds: the ones its latest frame drew.
  get heldCount(): number {
    return [...this.kept.made.values()].reduce((n, row) => n + row.size, 0);
  }

  // What a caller holding this memory across frames keeps of each one drawn.
  keep(left: MotionLeft): void {
    this.kept = handedMotion(left) ?? this.kept;
  }

  /**
   * The session's animation clock read at the wall instant `at`, running at
   * `speed` from it on (`Timeline.withRate`: no jump at `at`). The time since
   * the last drawn frame passed at the speed in force then; before the first
   * frame the timeline is the host clock itself, so a session that has only
   * ever run at 1x reads the wall instant at every frame. Reads only: the frame
   * that draws returns it as the anchor (`memory`).
   */
  clockAt(at: Instant, speed: number): FrameClock {
    return {
      wall: at,
      timeline:
        this.kept.anchor.rate === speed
          ? this.kept.anchor
          : Timeline.withRate(this.kept.anchor, at, speed),
    };
  }

  /**
   * The motion of each row of a render drawn at `clock` whose bar wears `name`,
   * given the row's strip items. Each loop newly selected by the bar or a
   * placement starts calm at its own t = 0: pulse at rest, shimmer entering
   * from off the row, wheel not yet turned. Records every placement
   * the render draws, fades in each one the last frame did not, and dissolves
   * out each one the last frame drew and this one does not. All of it comes
   * back as the frame's `memory`, which the turn that drew it keeps.
   */
  motion(
    name: EffectName,
    clock: FrameClock,
    given: FrameTransitions<Line>,
    flash: MenuFlash = null,
  ): FrameMotion<Line> {
    // Loop and transition starts are readings of the session animation clock.
    const at = animationAt(clock);
    // [LAW:one-source-of-truth] A transition reads its elapsed time on a
    // timeline that advances at the session rate and schedules on the host.
    const onSession = (t: number): Timeline =>
      Timeline.seek(clock.timeline, clock.wall, t);
    const { kept } = this;
    const inForce = selected(name, at, BAR_SCOPE, kept.inForce);
    const bar: Omit<Part, "owners"> = { scope: BAR_SCOPE, selection: inForce };
    const knownPlacements = kept.placements;
    const placements = new Map<string, InForce>();
    const known = kept.made;
    const made = new Map<string, Map<string, RowEffect>>();
    const own: OwnEffectFrame[] = [];
    const { last } = given;
    const inFlight = last?.passages ?? null;
    // [LAW:dataflow-not-control-flow] What this frame compares against is a
    // value: the last frame's placements, or none to compare at all.
    const basis: FadeBasis = !given.transitions
      ? "off"
      : inFlight !== null && last !== null
        ? "compared"
        : "fresh";
    // [LAW:one-source-of-truth] What a placement last drew, and what it was
    // passing through then, are the surface's record of its last frame.
    const before =
      basis === "compared"
        ? (id: string): Placed<Line> | undefined => {
            const record = last!.placements.get(id);
            return record?.kind === "drew"
              ? {
                  drawing: record.drawing,
                  passage: inFlight!.get(id) ?? null,
                }
              : undefined;
          }
        : null;
    const reachedIds = new Set<string>();
    const passages = new Map<string, Passage>();
    const fading: PassageFrame[] = [];
    const leaving: PassageFrame[] = [];
    const frame = {
      ...selectionFrame(inForce, at),
      speed: clock.timeline.rate,
      made: 0,
      reused: 0,
      own,
      basis,
      revision: given.source.revision,
      fades: fading,
      leaves: leaving,
    };

    // A transition beginning at this render's instant for the placement `id`
    // drew, veiling toward the ground it drew on.
    const begin = (
      transition: TransitionName,
      id: string,
      { ground }: Drawing<Line>,
    ): Passage => {
      const begun = EFFECT_CATALOGUE.transitions[transition]({
        z: noiseOffset(`${this.key}@${id}`) * NOISE_DEPTH,
      });
      return {
        name: transition,
        since: at,
        done: (t) => begun.done(t),
        effect: fromGround(begun.effect, ground),
      };
    };
    const over = ({ since, done }: Passage): boolean => done(at - since);

    // [LAW:types-are-the-program] What a placement passes through in this
    // frame, settled once, where the walk reaches it. One drawn now fades in
    // when the frame compared against did not draw it — or drew it leaving —
    // and keeps fading until its fade is over. One that draws nothing and was
    // drawn in that frame leaves now, holding what it drew there; one already
    // leaving keeps leaving, its held lines unchanged, until its dissolve is
    // over, when it is gone.
    const shown = (
      id: string,
      drawing: Drawing<Line>,
      last: Placed<Line> | undefined,
    ): Placed<Line> => {
      if (before === null) return { drawing, passage: null };
      if (!last || last.passage?.name === "dissolve")
        return { drawing, passage: begin("fade", id, drawing) };
      const was = last.drawing.observation;
      const now = drawing.observation;
      if (
        signalChanged(was?.signal, now?.signal) ||
        (now?.trace && now.trace.id !== was?.trace?.id)
      )
        return { drawing, passage: readingFade(at) };
      const passage = last.passage;
      return { drawing, passage: passage && !over(passage) ? passage : null };
    };
    const gone = (
      id: string,
      last: Placed<Line> | undefined,
    ): Placed<Line> | undefined => {
      // A placement that held nothing — it laid no row of its own, or went
      // with what it opened — has nothing to replay, so it is simply gone.
      if (
        last === undefined ||
        last.drawing.opened ||
        last.drawing.own.length === 0
      )
        return undefined;
      if (last.passage?.name === "dissolve")
        return over(last.passage) ? undefined : last;
      const held = { ...last.drawing, own: last.drawing.own.map(given.hold) };
      return { drawing: held, passage: begin("dissolve", id, held) };
    };
    // [LAW:single-enforcer] One placement, one passage per frame: the walk
    // reaches each placement once, and an id reached twice would settle two
    // passages under one name, the second overwriting the first.
    const reached = (id: string, lines: readonly Line[]): readonly Line[] => {
      if (reachedIds.has(id))
        throw new Error(`placement "${id}" was reached twice in one frame`);
      reachedIds.add(id);
      const last = before?.(id);
      const { drawing, deeper } = given.returned(id, lines);
      const now = drawing === null ? gone(id, last) : shown(id, drawing, last);
      if (now === undefined) return lines;
      if (now.passage !== null) {
        passages.set(id, now.passage);
        (now.passage.name === "fade" ? fading : leaving).push({
          placement: id,
          t: at - now.passage.since,
        });
      }
      return drawing === null ? [...now.drawing.own, ...deeper] : lines;
    };

    const ownPart = (
      placement: string,
      name: EffectName,
    ): Omit<Part, "owners"> => {
      let selection = placements.get(placement);
      if (selection === undefined) {
        selection = selected(
          name,
          at,
          placement,
          knownPlacements.get(placement),
        );
        placements.set(placement, selection);
        own.push({ placement, ...selectionFrame(selection, at) });
      }
      return { scope: placement, selection };
    };
    const effectOf = (
      rowKey: string,
      { scope, selection, light }: MovingPart,
    ): Effect => {
      const row = made.get(rowKey) ?? new Map<string, RowEffect>();
      made.set(rowKey, row);
      const key = paintKey(scope, light);
      const current = row.get(key);
      if (current !== undefined) return current.effect;
      const last = known.get(rowKey)?.get(key);
      if (last?.selection === selection) {
        frame.reused++;
        row.set(key, last);
        return last.effect;
      }

      const layers = new Map<LoopStart, Effect>();
      const paint = (start: LoopStart): Effect => {
        // [LAW:one-source-of-truth] A loop's origin chooses its noise: the
        // row for a global loop, the row and id for a placement's own. A
        // placement detaching from the bar keeps its surviving loops' pattern
        // as well as their phase, even on a row that must make them afresh.
        const inherited = known.get(rowKey)?.get(paintKey(start.origin, light));
        let layer = last?.layers.get(start) ?? inherited?.layers.get(start);
        if (layer === undefined) {
          const element =
            start.origin === BAR_SCOPE ? rowKey : `${rowKey}@${start.origin}`;
          const target = {
            z: noiseOffset(element) * NOISE_DEPTH,
            ...(light && { light }),
          };
          const loop = EFFECT_CATALOGUE.loops[start.name](target);
          // This inner timeline reads elapsed time on the session clock.
          // together() applies the host-to-session timeline to this composite.
          const timeline = Timeline.play(start.since);
          layer = (drawn) => Timeline.run(timeline, loop(drawn));
        }
        layers.set(start, layer);
        return layer;
      };
      // [LAW:composability] The loops paint in the selection's written order,
      // each over the last. rich-js enforces their combined contrast floor
      // wherever these layers paint the same colour.
      const [first, ...others] = selection.loops;
      const base = paint(first);
      const effect =
        others.length === 0 ? base : layered(base, ...others.map(paint));
      frame.made++;
      row.set(key, { selection, layers, effect });
      return effect;
    };

    // [LAW:one-type-per-behavior] A row's parts by scope: each effect the row
    // wears, once, confined to every item wearing it.
    const byScope = (items: readonly RowItem[]): Part[] => {
      const parts = new Map<string, Part & { owners: RichText[] }>();
      for (const { owner, placement } of items) {
        const part =
          placement.effect === FOLLOW_BAR
            ? bar
            : ownPart(placement.id, placement.effect);
        // A fan-lit placement shares the bar loop's start and noise origin.
        // Its measured light belongs to the placement that supplied the hue.
        const key = paintKey(part.scope, placement.light);
        const seen = parts.get(key);
        if (seen === undefined)
          parts.set(key, {
            ...part,
            light: placement.light,
            owners: [owner],
          });
        else seen.owners.push(owner);
      }
      return [...parts.values()];
    };

    // Each placement of a row passing through a transition, confined to its
    // own items: one per placement, drawn over whatever loop lights its cells.
    // With transitions off the walk compared nothing, so nothing passes.
    const passagesOf = (items: readonly RowItem[]): RowPart[] => {
      const byPlacement = new Map<string, RichText[]>();
      for (const { owner, placement } of items) {
        const mine = byPlacement.get(placement.id);
        if (mine === undefined) byPlacement.set(placement.id, [owner]);
        else mine.push(owner);
      }
      return [...byPlacement].flatMap(([id, owners]) => {
        const passage = passages.get(id) ?? null;
        return passage === null
          ? []
          : [
              {
                timeline: onSession(at - passage.since),
                effect: confined(passage.effect, ...owners),
              },
            ];
      });
    };

    // [LAW:dataflow-not-control-flow] A menu row wears the flash for the whole
    // of an idle period, dark until it begins, so the row says when it starts;
    // every other row, and every row while no idle period runs, wears nothing
    // more. The flash counts down to the moment the renderer's due turn closes
    // the menus (src/renderer/menu-idle.ts), a moment on the host clock, so it
    // runs there at rate 1 whatever the animation speed.
    const flashPart: RowPart[] =
      flash === null
        ? []
        : [
            {
              timeline: Timeline.play(flash.idleSince),
              effect: closingFlash(
                flash.fill,
                flash.text,
                flashBegins(flash.timeoutS),
              ),
            },
          ];
    const flashing = (kind: RowKind): RowPart[] =>
      kind === "menu" ? flashPart : [];

    const row = (
      rowName: RowName,
      kind: RowKind,
      items: readonly RowItem[],
    ): RowMotion => {
      // [LAW:dataflow-not-control-flow] Each item is drawn under its own
      // effect or the bar's. rich-js confines an effect to the colours of the
      // items it names and has no complement, so "the bar's everywhere else" is
      // the bar's confined to every item following it; with no item wearing
      // its own, everywhere else is the whole row, and the bar's needs no
      // confining.
      let hasOwn = false;
      for (const { placement } of items) {
        if (placement.light) hasOwn = true;
        if (placement.effect !== FOLLOW_BAR) hasOwn = true;
        else if (inForce.loops.length > 0)
          placements.set(placement.id, inForce);
      }
      const parts: readonly Part[] = hasOwn
        ? byScope(items)
        : [{ ...bar, owners: undefined }];
      // `none` is the floor of the effect domain and has no catalogue entry:
      // a part wearing it is drawn as it stands, and a row of such parts with
      // nothing passing through a transition is still — no `Effected` at all,
      // so it draws the bytes it always drew.
      const moving = parts.filter(isMoving);
      const passing = passagesOf(items);
      const flashed = flashing(kind);
      if (moving.length === 0 && passing.length === 0 && flashed.length === 0)
        return STILL;
      const rowKey = `${this.key}#${rowName}`;
      return {
        kind: "moving",
        time: clock.wall,
        wrap: (strip) =>
          new Effected(
            strip,
            together([
              ...moving.map((part) => {
                const effect = effectOf(rowKey, part);
                return {
                  timeline: clock.timeline,
                  effect:
                    part.owners === undefined
                      ? effect
                      : paintedOn(effect, part.owners),
                };
              }),
              ...passing,
              // Last, so a lit hold is the flash's over whatever a fade
              // veils: the menu is about to close.
              ...flashed,
            ]),
            { key: rowKey },
          ),
      };
    };

    return {
      // [LAW:dataflow-not-control-flow] With transitions off nothing is
      // compared or kept, so every placement draws exactly what it returned.
      placed: basis === "off" ? (_id, lines) => lines : reached,
      row,
      memory: () => ({
        motion: {
          kind: "ran",
          motion: { anchor: clock.timeline, inForce, placements, made, frame },
        },
        // A frame drawn with transitions off is kept as no frame at all:
        // nothing can be compared against it.
        passages: basis === "off" ? null : passages,
      }),
    };
  }
}
