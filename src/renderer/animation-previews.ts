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

type Preview =
  | { kind: "impact"; playback: WindowPreview }
  | { kind: "glyph"; motion: GlyphAnimation; clock: GlyphClock; rate: number };

interface PreviewDraw {
  readonly frame: Frame;
  readonly window?: WindowPreview;
  readonly accept?: () => void;
}

// [LAW:no-ambient-temporal-coupling] Each click owns a distinct request,
// even on replay. A delayed receipt can advance only the one it sampled.
export class AnimationPreviews {
  private readonly active = new Map<SessionId, Preview>();

  play(session: SessionId, id: string, speed: string | null): void {
    const group = ANIMATION_GROUPS.find((g) => Object.hasOwn(g.examples, id));
    if (!group) throw new Error(`Unknown animation example "${id}"`);
    const rate = (PREVIEW_RATES.find((r) => r.id === speed) ?? PREVIEW_RATES[0])
      .rate;
    const seed = textHash(session);
    this.active.set(
      session,
      group.kind === "impact"
        ? {
            kind: "impact",
            playback: { motion: group.examples[id]!.motion, seed, rate },
          }
        : {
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
    visible: boolean,
    readings: Readings,
  ): PreviewDraw | undefined {
    const request = this.active.get(session);
    if (!request || drawing.by === "request") return;
    const window = drawing.surface === "window";
    // A terminal feed may still be serving the handoff line under WebKit.
    if (window !== (lane === "window") || !visible) return;
    const accept = (next?: Preview) => () => {
      if (this.active.get(session) !== request) return;
      if (next) this.active.set(session, next);
      else this.active.delete(session);
    };
    if (!frame.rows.length || frame.rows.some((row) => row.kind === "menu"))
      return { frame, accept: accept() };
    if (request.kind === "impact")
      return {
        frame,
        window: window ? request.playback : undefined,
        accept: accept(),
      };

    const { motion, clock, rate } = request;
    const drawn = drawEntrance(motion, clock, frame, readings, rate);
    const next = drawn.next;
    return {
      frame: drawn.frame,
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
