import type { Drawing } from "../config/lanes.js";
import type { SessionId } from "../daemon/foundations/session-id.js";
import type { RenderedLine } from "../dsl/node-registry.js";
import type { DrawnFrame } from "../dsl/render.js";
import type { Frame } from "../render/frame.js";
import {
  sameClock,
  type SettingsTransition,
} from "../renderer-interface/settings-transition.js";
import {
  handedMotion,
  SessionEffects,
  type SessionMotion,
} from "../render/effect.js";
import type { RichText, Timeline } from "@promptctl/rich-js";
import { faultsNote, KEPT_FAULTS } from "../renderer-interface/noted-faults.js";
import {
  idleAfterDraw,
  MenuIdle,
  type DrawnMenu,
  type Idle,
} from "./menu-idle.js";
import { combinedWarnings, type FrameWarnings } from "./render-warnings.js";
import { evictedPast } from "../utils/recency.js";
import type { FeedScene } from "./feed-scene.js";

export type DrawSurface = Drawing["by"];
const SURFACES: readonly DrawSurface[] = ["request", "feed"];
const MAX_SESSIONS = 256;

export interface FrameLayout {
  readonly feedScene?: FeedScene;
  readonly record: DrawnFrame["memory"]["record"];
  readonly segments: ReadonlyMap<string, readonly RichText[]>;
}

// [LAW:types-are-the-program] The immutable observations one draw produces.
// The renderer only keeps this value when the host confirms its presentation.
export interface FrameObservation {
  // A split feed has no single outgoing picture. FrameFeeds owns the
  // confirmed cells of each subscriber in that case.
  readonly rows: Frame["rows"] | null;
  readonly layout: FrameLayout;
  readonly motion: DrawnFrame["memory"]["motion"];
  readonly diagnostics: FrameWarnings;
  readonly copies: ReadonlyMap<string, string>;
  readonly menu: DrawnMenu;
  readonly config: symbol;
}

export interface FrameCandidate {
  readonly session: SessionId;
  readonly by: DrawSurface;
  readonly target: symbol;
  readonly drawing?: Drawing;
  readonly transition?: SettingsTransition;
  readonly frame: FrameObservation;
}

interface AcceptedFrame extends Omit<
  FrameObservation,
  "layout" | "copies" | "motion" | "menu"
> {
  readonly id: number;
  readonly paint?: number;
  readonly target: symbol;
  // Once its view retires, keep presentation facts that do not hold a layout.
  readonly layout: FrameLayout | null;
  readonly copies: FrameObservation["copies"] | null;
}

interface SessionFrames {
  readonly surfaces: Partial<Record<DrawSurface, AcceptedFrame>>;
  // The session's motion, and the receipt of the frame that ran it.
  readonly motion?: {
    readonly id: number;
    readonly motion: SessionMotion;
    readonly drawing?: Drawing;
  };
  readonly idle?: Idle;
}

const latestOf = ({ request, feed }: SessionFrames["surfaces"]) =>
  request !== undefined && (feed === undefined || request.id > feed.id)
    ? request
    : feed;

export interface Acceptance {
  readonly faults: string | null;
}

// [LAW:single-enforcer] These are the renderer's accepted frame values.
// Surface identities isolate layout while draw order gives the session one
// animation and idle timeline. Updating either commits one session record.
export class PresentedFrames {
  // Logical draw order is independent of host effect IDs. A local WebKit
  // commit interleaves with late terminal receipts without consuming a wire ID.
  private order = 0;
  nextOrder(): number {
    return ++this.order;
  }

  private readonly sessions = new Map<SessionId, SessionFrames>();
  private readonly configs = new WeakMap<object, symbol>();

  readonly menuIdle = new MenuIdle({
    get: (session) => this.sessions.get(session)?.idle,
    set: (session, idle) => {
      const prior = this.sessions.get(session) ?? { surfaces: {} };
      this.store(session, { ...prior, idle });
    },
    delete: (session) => {
      const prior = this.sessions.get(session);
      if (prior !== undefined)
        this.sessions.set(session, { ...prior, idle: undefined });
    },
    entries: () => this.idleEntries(),
  });

  constructor(
    private readonly evicted: (session: SessionId) => void = () => {},
    private readonly maxSessions = MAX_SESSIONS,
  ) {}

  private *idleEntries(): Iterable<readonly [SessionId, Idle]> {
    // A click/expiry changes the existing key in place during iteration.
    for (const [session, { idle }] of this.sessions)
      if (idle !== undefined) yield [session, idle];
  }

  private store(session: SessionId, value: SessionFrames): void {
    if (this.sessions.has(session)) {
      this.sessions.set(session, value);
      return;
    }
    this.sessions.set(session, value);
    // [LAW:no-ambient-temporal-coupling] Losing the predecessor also retires
    // the old targets, so a pending older draw cannot repopulate it.
    for (const oldest of evictedPast(this.sessions, this.maxSessions))
      this.evicted(oldest);
  }

  // [LAW:no-shared-mutable-globals] The token identifies a config without
  // holding that config alive once its view's layout has retired.
  configOf(config: object): symbol {
    const held = this.configs.get(config);
    if (held !== undefined) return held;
    const token = Symbol();
    this.configs.set(config, token);
    return token;
  }

  accept(
    id: number,
    { session, by, target, frame, drawing, transition }: FrameCandidate,
    checkpoint?: (
      drawn: SettingsTransition,
      clock: SettingsTransition["clock"],
    ) => SettingsTransition["clock"],
  ): Acceptance | null {
    const prior = this.sessions.get(session) ?? { surfaces: {} };
    const previous = prior.surfaces[by];
    if (previous !== undefined && id <= previous.id) return null;
    const latest = latestOf(prior.surfaces);
    const { motion: left, menu, ...surface } = frame;
    const handed = handedMotion(left);
    const held = prior.motion;
    let motion = held;
    if (handed && (held === undefined || id > held.id)) {
      let anchor = handed.anchor;
      // A speculative draw can predate another receipt that changed the
      // speed. Either its input clock or its accepted predecessor can differ.
      if (
        checkpoint &&
        transition &&
        anchor.playing &&
        (!sameClock(transition.clock, anchor) ||
          !sameClock(held?.motion.anchor, anchor))
      ) {
        anchor = checkpoint(transition, anchor);
      }
      motion = {
        id,
        drawing,
        motion: anchor === handed.anchor ? handed : { ...handed, anchor },
      };
    }
    const next: AcceptedFrame = { ...surface, id, target };
    const newer = latest === undefined || id > latest.id;
    // A surface with no accepted frame has no fault list, so its first
    // frame's faults are spelled whole, an empty list included.
    const faults = faultsNote(
      surface.diagnostics.faults,
      previous?.diagnostics.faults,
    );
    this.sessions.delete(session);
    this.store(session, {
      surfaces: { ...prior.surfaces, [by]: next },
      // [LAW:one-source-of-truth] Keep one motion cache, even when both
      // surfaces retain their layout, ordered among the frames that ran it:
      // an older receipt cannot rewind it, and a frame that ran no effect
      // neither replaces it nor counts as newer, so a lane frame drawn before
      // it and accepted after it still lands.
      motion,
      idle: newer ? idleAfterDraw(prior.idle, menu) : prior.idle,
    });
    return { faults: faults === KEPT_FAULTS ? null : faults };
  }

  private on(session: SessionId, by: DrawSurface): AcceptedFrame | undefined {
    return this.sessions.get(session)?.surfaces[by];
  }

  // [LAW:no-ambient-temporal-coupling] The painter borrows the fitted feed
  // frame. Only a successful paint of that same frame can change its ink.
  acceptPaint(
    session: SessionId,
    base: number,
    paint: number,
    rows: Frame["rows"],
  ): void {
    const prior = this.sessions.get(session);
    const feed = prior?.surfaces.feed;
    if (
      !prior ||
      !feed?.rows ||
      feed.id !== base ||
      paint <= (feed.paint ?? base)
    )
      return;
    this.sessions.set(session, {
      ...prior,
      surfaces: {
        ...prior.surfaces,
        feed: { ...feed, paint, rows },
      },
    });
  }

  // [LAW:no-ambient-temporal-coupling] A config successor retires the old
  // evaluation tree immediately. Its predecessor stays on screen until
  // another delivery replaces it, just like the targets for copy actions.
  displayed(session: SessionId, by: DrawSurface): Frame["rows"] | undefined {
    return this.on(session, by)?.rows ?? undefined;
  }

  layout(
    session: SessionId,
    by: DrawSurface,
    target: symbol,
  ): FrameLayout | undefined {
    const held = this.on(session, by);
    return held?.target === target ? (held.layout ?? undefined) : undefined;
  }

  latestLayout(
    session: SessionId,
    targets: Readonly<Record<DrawSurface, symbol>>,
  ): FrameLayout | undefined {
    const drawn = (by: DrawSurface) => {
      const frame = this.on(session, by);
      return frame?.target === targets[by] && frame.layout !== null
        ? frame
        : undefined;
    };
    return (
      latestOf({ request: drawn("request"), feed: drawn("feed") })?.layout ??
      undefined
    );
  }

  diagnostics(session: SessionId, by: DrawSurface): FrameWarnings | undefined {
    return this.on(session, by)?.diagnostics;
  }

  warnings(session: SessionId, by: DrawSurface, config: symbol) {
    return combinedWarnings(
      SURFACES.flatMap((surface) => {
        const held = this.on(session, surface);
        return held !== undefined && (surface === by || held.config === config)
          ? [held.diagnostics]
          : [];
      }),
    );
  }

  drawingFps(session: SessionId): number {
    // A passive statusline receipt can be newer than the moving feed's.
    const drawing = this.sessions.get(session)?.motion?.drawing;
    return drawing?.by === "feed" ? drawing.fps : 1;
  }

  effects(
    session: SessionId,
    fallback?: Timeline,
  ): SessionEffects<RenderedLine> {
    // A handoff restores a cold clock. Once a frame ran, its accepted clock
    // keeps advancing even after the last stored transition has landed.
    return new SessionEffects(
      session,
      this.sessions.get(session)?.motion?.motion,
      fallback,
    );
  }

  copy(session: SessionId, by: DrawSurface, key: string): string | undefined {
    return this.on(session, by)?.copies?.get(key);
  }

  retireView(
    session: SessionId,
    targets: Readonly<Record<DrawSurface, symbol>>,
    successor: boolean,
  ): void {
    const prior = this.sessions.get(session);
    if (prior === undefined) return;
    const surfaces = { ...prior.surfaces };
    for (const by of SURFACES) {
      const held = surfaces[by];
      if (held === undefined || (successor && held.target !== targets[by]))
        continue;
      surfaces[by] = {
        ...held,
        layout: null,
        copies: successor ? held.copies : null,
        rows: successor ? held.rows : null,
      };
    }
    this.sessions.set(session, { ...prior, surfaces });
  }

  stopDrawing(session: SessionId, by: DrawSurface): void {
    const prior = this.sessions.get(session);
    const held = prior?.surfaces[by];
    if (prior === undefined || held === undefined) return;
    this.sessions.set(session, {
      ...prior,
      surfaces: {
        ...prior.surfaces,
        [by]: { ...held, layout: null, copies: null, rows: null },
      },
    });
  }

  retire(session: SessionId): void {
    this.sessions.delete(session);
  }

  stats(): {
    readonly effects: { sessions: number; effects: number };
    readonly passages: number;
  } {
    let sessions = 0;
    let effects = 0;
    let passages = 0;
    for (const held of this.sessions.values()) {
      if (held.motion !== undefined) {
        sessions++;
        for (const effectsOfRow of held.motion.motion.made.values())
          effects += effectsOfRow.size;
      }
      for (const by of SURFACES)
        passages += held.surfaces[by]?.layout?.record.passages?.size ?? 0;
    }
    return { effects: { sessions, effects }, passages };
  }
}
