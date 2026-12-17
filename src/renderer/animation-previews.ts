import type { Drawing, Lane } from "../config/lanes.js";
import type { SessionId } from "../daemon/foundations/session-id.js";
import {
  ANIMATION_GROUPS,
  PREVIEW_RATES,
  type WindowPreview,
} from "../render/animation-examples.js";
import type { Frame } from "../render/frame.js";
import type { GlyphAnimation } from "../render/glyph-motion.js";
import type { Subscriptions } from "../renderer-interface/interface.js";
import type { Readings } from "../utils/instant.js";
import { textHash } from "../utils/seed.js";
import { drawEntrance, type GlyphClock } from "./terminal-startup.js";

export type PreviewRequest =
  | {
      readonly target: "debug";
      readonly id: string;
      readonly speed: string | null;
    }
  | { readonly target: "bar"; readonly id: string };

type Preview = { readonly target: PreviewRequest["target"] } & (
  | { kind: "impact"; playback: Omit<WindowPreview, "barRows"> }
  | { kind: "glyph"; motion: GlyphAnimation; clock: GlyphClock; rate: number }
);

interface PreviewDraw {
  readonly frame: Frame;
  readonly window?: WindowPreview;
  readonly accept?: () => void;
}

// [LAW:no-ambient-temporal-coupling] Each click owns a distinct request,
// even on replay. A delayed receipt can advance only the one it sampled.
export class AnimationPreviews {
  private readonly active = new Map<SessionId, Preview>();

  play(session: SessionId, request: PreviewRequest): void {
    const { id, target } = request;
    const group = ANIMATION_GROUPS.find((g) => Object.hasOwn(g.examples, id));
    if (!group) throw new Error(`Unknown animation example "${id}"`);
    const rate =
      target === "debug"
        ? (
            PREVIEW_RATES.find((r) => r.id === request.speed) ??
            PREVIEW_RATES[0]
          ).rate
        : 1;
    const seed = textHash(session);
    this.active.set(
      session,
      group.kind === "impact"
        ? {
            target,
            kind: "impact",
            playback: { motion: group.examples[id]!.motion, seed, rate },
          }
        : {
            target,
            kind: "glyph",
            motion: group.examples[id]!.motion,
            clock: { kind: "ready", seed },
            rate,
          },
    );
  }

  drop(session: SessionId): void {
    this.active.delete(session);
  }

  // An undelivered request belongs to the renderer where it was made.
  discardMoved(
    before: Subscriptions["lanes"],
    after: Subscriptions["lanes"],
  ): void {
    for (const session of this.active.keys())
      if (before[session]?.lane !== after[session]?.lane) this.drop(session);
  }

  draw(
    session: SessionId,
    frame: Frame,
    drawing: Drawing,
    lane: Lane | null,
    view: { debugging: boolean; visible: boolean },
    readings: Readings,
  ): PreviewDraw | undefined {
    const request = this.active.get(session);
    if (!request || drawing.by === "request") return;
    const window = drawing.surface === "window";
    // A terminal feed may still be serving the handoff line under WebKit.
    if (window !== (lane === "window") || !view.visible) return;
    const accept = (next?: Preview) => () => {
      if (this.active.get(session) !== request) return;
      if (next) this.active.set(session, next);
      else this.active.delete(session);
    };
    // [LAW:one-source-of-truth] The fit decides which physical rows
    // belong to the bar, including wraps. The controls stay live in place.
    const barRows = frame.rows.flatMap((row, i) =>
      row.kind === "bar" ? [i] : [],
    );
    const here =
      request.target === "debug"
        ? view.debugging
        : !frame.rows.some((row) => row.kind === "menu");
    if (!here || !barRows.length) return { frame, accept: accept() };
    if (request.kind === "impact")
      return {
        frame,
        window: window ? { ...request.playback, barRows } : undefined,
        accept: accept(),
      };

    const { motion, clock, rate } = request;
    const bar = { ...frame, rows: barRows.map((i) => frame.rows[i]!) };
    const drawn = drawEntrance(motion, clock, bar, readings, rate);
    const next = drawn.next;
    const rows = frame.rows.slice();
    barRows.forEach((index, i) => {
      rows[index] = drawn.frame.rows[i]!;
    });
    return {
      frame: { ...drawn.frame, rows },
      accept:
        next === clock
          ? undefined
          : accept(
              typeof next === "string"
                ? undefined
                : { ...request, clock: next },
            ),
    };
  }
}
