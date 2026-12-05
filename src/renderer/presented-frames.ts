import type { Drawing } from "../config/lanes.js";
import type { SessionId } from "../daemon/foundations/session-id.js";
import type { RenderedLine } from "../dsl/node-registry.js";
import type { DrawnFrame } from "../dsl/render.js";
import { SessionEffects } from "../render/effect.js";
import type { RichText } from "@promptctl/rich-js";
import type { EffectId } from "../renderer-interface/interface.js";
import { faultsNote, KEPT_FAULTS } from "../renderer-interface/noted-faults.js";
import {
  idleAfterDraw,
  MenuIdle,
  type DrawnMenu,
  type Idle,
} from "./menu-idle.js";
import { combinedWarnings, type FrameWarnings } from "./render-warnings.js";
import { evictedPast } from "../utils/recency.js";

export type DrawSurface = Drawing["by"];
const SURFACES: readonly DrawSurface[] = ["request", "feed"];
const MAX_SESSIONS = 256;
// How many of the runs a surface's view delivered it keeps, newest first: a
// bar draws a few run actions, and a click on a frame its next draw replaced
// still names one of the latest.
const MAX_DELIVERED_RUNS = 64;

// [LAW:one-source-of-truth] The runs a surface's view has delivered: the
// frame's own, after those its earlier frames drew, the newest kept. A click
// on an earlier frame's run still runs what that frame drew.
const deliveredRuns = (
  prior: ReadonlySet<string> | null,
  drawn: ReadonlySet<string>,
): ReadonlySet<string> =>
  new Set(
    [...(prior ?? [])]
      .filter((key) => !drawn.has(key))
      .concat([...drawn])
      .slice(-MAX_DELIVERED_RUNS),
  );

export interface FrameLayout {
  readonly record: DrawnFrame["memory"]["record"];
  readonly segments: ReadonlyMap<string, readonly RichText[]>;
}

// [LAW:types-are-the-program] The immutable observations one draw produces.
// The renderer only keeps this value when the host confirms its presentation.
export interface FrameObservation {
  readonly layout: FrameLayout;
  readonly motion: DrawnFrame["memory"]["motion"];
  readonly diagnostics: FrameWarnings;
  readonly copies: ReadonlyMap<string, string>;
  // The runs its links can launch, by their key (src/render/drawn-link.ts).
  readonly runs: ReadonlySet<string>;
  readonly menu: DrawnMenu;
  readonly config: symbol;
}

export interface FrameCandidate {
  readonly session: SessionId;
  readonly by: DrawSurface;
  readonly target: symbol;
  readonly frame: FrameObservation;
}

interface AcceptedFrame extends Omit<
  FrameObservation,
  "layout" | "copies" | "runs" | "motion" | "menu"
> {
  readonly id: EffectId;
  readonly target: symbol;
  // Once its view retires, keep presentation facts that do not hold a layout.
  readonly layout: FrameLayout | null;
  readonly copies: FrameObservation["copies"] | null;
  readonly runs: FrameObservation["runs"] | null;
}

interface SessionFrames {
  readonly surfaces: Partial<Record<DrawSurface, AcceptedFrame>>;
  readonly motion?: FrameObservation["motion"];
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
    id: EffectId,
    { session, by, target, frame }: FrameCandidate,
  ): Acceptance | null {
    const prior = this.sessions.get(session) ?? { surfaces: {} };
    const previous = prior.surfaces[by];
    if (previous !== undefined && id <= previous.id) return null;
    const latest = latestOf(prior.surfaces);
    const { motion, menu, ...surface } = frame;
    // A view that replaced the one its surface last delivered (a config
    // reload) starts its runs afresh, so an edited run's old links run nothing.
    const runs = deliveredRuns(
      previous?.target === target ? previous.runs : null,
      surface.runs,
    );
    const next: AcceptedFrame = { ...surface, id, target, runs };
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
      // surfaces retain their layout. An older receipt cannot rewind it.
      motion: newer ? motion : prior.motion,
      idle: newer ? idleAfterDraw(prior.idle, menu) : prior.idle,
    });
    return { faults: faults === KEPT_FAULTS ? null : faults };
  }

  private on(session: SessionId, by: DrawSurface): AcceptedFrame | undefined {
    return this.sessions.get(session)?.surfaces[by];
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

  effects(session: SessionId): SessionEffects<RenderedLine> {
    return new SessionEffects(session, this.sessions.get(session)?.motion);
  }

  copy(session: SessionId, by: DrawSurface, key: string): string | undefined {
    return this.on(session, by)?.copies?.get(key);
  }

  // Whether either surface's view delivered the run under `key` for the
  // session, in its frames still kept.
  drewRun(session: SessionId, key: string): boolean {
    return SURFACES.some((by) => this.on(session, by)?.runs?.has(key) === true);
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
        // A retired view's runs launch nothing, a successor's included: its
        // config may declare them otherwise.
        runs: null,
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
        [by]: { ...held, layout: null, copies: null, runs: null },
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
        for (const effectsOfRow of held.motion.made.values())
          effects += effectsOfRow.size;
      }
      for (const by of SURFACES)
        passages += held.surfaces[by]?.layout?.record.passages?.size ?? 0;
    }
    return { effects: { sessions, effects }, passages };
  }
}
