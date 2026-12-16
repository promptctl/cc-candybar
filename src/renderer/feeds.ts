// Each watched session's frames, as the renderer schedules them: a feed is
// open while the host's
// viewers name its session, and decides, on the renderer's ticks, when its
// next frame is drawn. The host owns who watches and what each was sent: a
// frame drawn here goes out in the turn's output, and the host judges, per
// subscriber, whether it changed.
//
// [LAW:no-ambient-temporal-coupling] A feed's schedule is state: the tick its
// next frame falls due, or none while its session has no view to draw. A wake
// brings an ordinary frame forward, never closer to the last frame than the
// feed's spacing. A thrown draw has a retry tick wakes cannot move.

import {
  distributionOf,
  durationHistogram,
  encodedOf,
  recordMs,
  type Histogram,
} from "../daemon/foundations/durations.js";
import type { SessionId } from "../daemon/foundations/session-id.js";
import {
  answerOf,
  MOVING_FPS,
  perLane,
  UNFOLLOWED,
  UNFOLLOWED_FEEDS,
  type Lane,
  type LaneFeeds,
} from "../config/lanes.js";
import type { Frame } from "../render/frame.js";
import type { PrepareDelivery } from "./draw-bar.js";
import type { Pointer } from "../click/gesture.js";
import {
  followingOf,
  type FeedFrame,
  type PushedFrame,
  type SessionViewers,
  type Viewers,
} from "../renderer-interface/interface.js";
import type { LogLevel } from "../utils/logger.js";
import {
  earliestOf,
  type Instant,
  type Readings,
  type Tick,
} from "../utils/instant.js";
import { runEach } from "../utils/run-each.js";
import { compareStructural } from "mobx";
import { JuicedStartup } from "./juiced-startup.js";
import { textHash } from "../utils/seed.js";

// Milliseconds from the start of one frame to the next: the closest a feed
// draws a bar on a screen, and the furthest apart it draws any bar — what a
// bar that says nothing of its next change, or sits on no screen, is drawn at,
// since its data and the clock (an age, a time of day) still move it.
export interface FeedPeriods {
  readonly moving: number;
  readonly still: number;
}

// 30 fps is the rate rich-js's effects were signed off at (EFFECT_CURVES), so a
// continuous effect is drawn at it, and one a second the rate Claude Code
// itself reaches.
export const FEED_PERIODS: FeedPeriods = {
  moving: 1000 / MOVING_FPS,
  still: 1000,
};

// Why a feed's next frame was brought forward: a value its bar reads changed
// (`data`), its session's own state moved (`state`), its config reloaded
// (`reload`), its pane came on or off a screen (`visibility`), who watches it
// changed (`viewers`), which its frame draws, or a click on its bar was handled
// (`interaction`).
export const WAKE_CAUSES = [
  "data",
  "state",
  "reload",
  "visibility",
  "viewers",
  "interaction",
] as const;

export type WakeCause = (typeof WAKE_CAUSES)[number];

// The window a lane's frame rate is counted over, in seconds of ticks.
const RATE_WINDOW_S = 1;

// One late timer should not make a warning flicker. Count whole missed
// intervals within a second and hold the last report across recovery.
const MISSED_INTERVALS = 3;
const LAG_HOLD_S = 2;

// [LAW:no-ambient-temporal-coupling] How far after the due's wall instant the
// change a frame was set for may lie, and the frame still be drawn for the
// change: the wall reads whole milliseconds and a change lands at an exact
// instant, so a frame drawn for the reading would show the step before its
// change and be drawn again. Scheduling never reads this instant.
const TIMER_RESOLUTION_S = 0.002;

// How often a long-lived feed writes its summary to the log.
const SUMMARY_EVERY_S = 60;

// One draw, what it cost in parts, and the render event if it failed.
export interface FeedDraw {
  readonly frame: FeedFrame<Frame>;
  // How many of the view's parts the frame evaluated (src/dsl/parts.ts).
  readonly evaluated: number;
  // How many strip items dividing cells too wide for a line added.
  readonly cellBreaks: number;
  readonly failure: { readonly level: LogLevel; readonly line: string } | null;
}

export interface FeedDeps {
  // Draws a frame of the session for the wall instant `at`, or null while it
  // has no view: a frame opens none. `fps` is the feed's ceiling, which the
  // frame shows. [LAW:one-source-of-truth] The ceiling the feed's spacing
  // sets, never a count of frames or the gap between two: a frame showing
  // either changes whenever it does, and is pushed for it, so a still bar
  // would never be still.
  readonly draw: (
    sessionId: SessionId,
    fps: number,
    readings: Readings,
    following: ReadonlySet<Lane>,
    feeds: LaneFeeds,
    pointer: Pointer | null,
    prepare: PrepareDelivery,
    inputs: symbol,
    startup?: JuicedStartup,
  ) => FeedDraw | null;
  // [LAW:no-ambient-temporal-coupling] Keeps a reference to the session's view from the
  // feed's open to its close, and wakes the feed whenever the session's own
  // state changes: the feed being open is what keeps them.
  readonly pin: (sessionId: SessionId) => () => void;
  readonly log: (level: LogLevel, line: string) => void;
  readonly periods: FeedPeriods;
}

// [LAW:no-ambient-temporal-coupling] One deadline, including a retry. Only an
// ordinary scheduled frame can refer to the wall instant of a bar change.
type FeedSchedule =
  | { readonly kind: "waiting"; readonly next: null }
  | {
      readonly kind: "frame";
      readonly next: Tick;
      readonly change: Instant | null;
      readonly movingMs?: number;
    }
  | { readonly kind: "retry"; readonly next: Tick };

interface Feed {
  readonly sessionId: SessionId;
  lag: { first: Tick; missed: number; worstMs: number } | null;
  warning: { until: Tick; lateMs: number } | null;
  inputs: symbol;
  viewers: SessionViewers;
  startup?: JuicedStartup;
  schedule: FeedSchedule;
  // The tick the last frame was drawn at: what a wake is spaced from.
  last: Tick;
  // The last frame drawn, which a lane's rate counts changes against.
  frame: FeedFrame<Frame> | null;
  // The ticks at which each followed lane's answer changed, within the
  // window: a subscriber's hand-over on joining is not one.
  readonly rates: Map<Lane, Tick[]>;
  readonly opened: Tick;
  summarizedAt: Tick;
  drawn: number;
  // Frames due that found no view to draw, and waited.
  noView: number;
  // Next frames set sooner than the still period, because the bar changes
  // sooner on a screen, and those held to it only because it was on no
  // screen: counts of the decision.
  moving: number;
  unseen: number;
  failed: number;
  evaluated: number;
  cellBreaks: number;
  readonly woke: Record<WakeCause, number>;
  // Wakes that found the next frame already as early as the spacing allows.
  coalesced: number;
  // [LAW:nothing-unseen] How late each frame was drawn, from the tick it fell
  // due to the tick of the turn that drew it.
  readonly lateness: Histogram;
  readonly unpin: () => void;
}

// [LAW:one-source-of-truth] Sample the selected presentation without encoding
// it. Timing, pending sources and row roles do not change the visible runs.
// The host separately deduplicates the bytes it actually sends.
function sameDraw(
  previous: FeedFrame<Frame> | null,
  next: FeedFrame<Frame>,
  lane: Lane,
): boolean {
  if (next.kind === "failed")
    return previous?.kind === "failed" && previous.message === next.message;
  if (previous?.kind !== "drawn") return false;
  const forLane = ({ bar, handoff }: typeof next) =>
    answerOf({ resp: bar, statusline: handoff ?? bar }, lane);
  const before = forLane(previous);
  const after = forLane(next);
  return (
    before.depth === after.depth &&
    before.rows.length === after.rows.length &&
    before.rows.every(({ runs }, row) =>
      compareStructural(runs, after.rows[row]?.runs),
    )
  );
}

// [LAW:one-source-of-truth] The frames a second a spacing allows: the most a
// feed draws its bar at, never a time it measured.
const paceOf = (period: number): number => Math.round(1000 / period);

// [LAW:no-shared-mutable-globals] Every watched session's feed: one owner, the
// renderer.
export class Feeds {
  private readonly feeds = new Map<SessionId, Feed>();
  private drawnTotal = 0;

  constructor(private readonly deps: FeedDeps) {}

  // [LAW:one-source-of-truth] Who watches each session now, whole: a feed
  // opens for a session named and closes for one no longer named, and a feed
  // whose viewers moved is brought forward, since who follows it is drawn
  // into its frame. A feed's first frame falls due at once, in a later turn
  // than this one.
  // Each feed is its own error boundary: one whose pin or unpin throws keeps
  // no other feed from opening or closing.
  view(viewers: Viewers, tick: Tick): void {
    runEach([
      ...[...this.feeds.values()]
        .filter((feed) => !Object.hasOwn(viewers, feed.sessionId))
        .map((feed) => () => this.close(feed, tick)),
      ...(Object.entries(viewers) as Array<[SessionId, SessionViewers]>).map(
        ([sessionId, seen]) =>
          () =>
            this.see(sessionId, seen, tick),
      ),
    ]);
  }

  private see(sessionId: SessionId, seen: SessionViewers, tick: Tick): void {
    const feed = this.feeds.get(sessionId);
    if (feed === undefined) {
      this.open(sessionId, seen, tick);
      return;
    }
    const before = feed.viewers;
    feed.viewers = seen;
    if (!terminalDrawing(seen)) clearLag(feed);
    this.keepRates(feed);
    if (before.shown !== seen.shown) this.wake(sessionId, "visibility", tick);
    else if (JSON.stringify(before) !== JSON.stringify(seen))
      this.wake(sessionId, "viewers", tick);
  }

  // Something the session's bar shows changed, for `cause`: its next frame,
  // if anyone watches it, falls due as soon as the feed's spacing allows.
  wake(sessionId: SessionId, cause: WakeCause, tick: Tick): void {
    const feed = this.feeds.get(sessionId);
    if (feed === undefined) return;
    // A coalesced wake still retires the layout fitted before this change.
    feed.inputs = Symbol();
    feed.woke[cause]++;
    const { kind, next } = feed.schedule;
    // [LAW:no-ambient-temporal-coupling] A visible control that changed in
    // this click can respond on the next host turn, including while an
    // animation is at its frame ceiling. Background data and animation keep
    // their budget. Several clicks before the draw share that draw.
    const soonest =
      cause === "interaction" && feed.viewers.shown
        ? tick
        : (Math.max(tick, feed.last + this.spacingOf(feed)) as Tick);
    if (kind === "retry" || (next !== null && next <= soonest)) {
      feed.coalesced++;
      return;
    }
    feed.schedule = { kind: "frame", next: soonest, change: null };
  }

  // The earliest tick a feed's next frame falls due, or null when none waits
  // on a tick.
  next(): Tick | null {
    return earliestOf(
      [...this.feeds.values()].map((feed) => feed.schedule.next),
    );
  }

  // [LAW:dataflow-not-control-flow] The frames due by this turn's tick, each
  // drawn into `frames` and its next set, in the order the feeds opened. Each
  // feed is its own error boundary, so one that throws keeps no other's frame
  // from going out, and it is due again a still period on: a feed that throws
  // on every frame throws once a still period, never at every turn.
  drawDue(
    readings: Readings,
    frames: PushedFrame[],
    prepare: PrepareDelivery,
  ): void {
    const { tick } = readings;
    runEach(
      [...this.feeds.values()]
        .flatMap((feed) => {
          const { next } = feed.schedule;
          return next !== null && next <= tick ? [{ feed, next }] : [];
        })
        .map(({ feed, next }) => () => {
          const lateMs = (tick - next) * 1000;
          recordMs(feed.lateness, lateMs);
          this.noteLag(feed, tick, lateMs);
          try {
            const frame = this.drawOne(feed, readings, prepare);
            if (frame !== null) frames.push(frame);
            if (tick - feed.summarizedAt >= SUMMARY_EVERY_S)
              this.summarize(feed, "running", tick);
          } catch (thrown) {
            clearLag(feed);
            feed.schedule = {
              kind: "retry",
              next: (tick + this.deps.periods.still / 1000) as Tick,
            };
            throw thrown;
          }
        }),
    );
  }

  // The lanes that follow the session and draw it now.
  following(sessionId: SessionId): ReadonlySet<Lane> {
    return followingOf(this.feeds.get(sessionId)?.viewers);
  }

  // [LAW:nothing-unseen] Delay at the scheduled draw, independent of
  // unchanged frames, transport backpressure and terminal presentation.
  overrunOf(sessionId: SessionId, tick: Tick): number | null {
    const warning = this.feeds.get(sessionId)?.warning;
    return warning && tick < warning.until ? warning.lateMs : null;
  }

  private noteLag(feed: Feed, tick: Tick, lateMs: number): void {
    const { schedule } = feed;
    if (
      schedule.kind !== "frame" ||
      schedule.movingMs === undefined ||
      !terminalDrawing(feed.viewers)
    )
      return;
    // Only a naturally scheduled change has a period. An initial draw,
    // an early wake and a retry have no animation deadline to miss.
    const missed = Math.floor(lateMs / schedule.movingMs);
    if (!missed) return;
    if (!feed.lag || tick - feed.lag.first >= RATE_WINDOW_S)
      feed.lag = { first: tick, missed: 0, worstMs: 0 };
    feed.lag.missed += missed;
    feed.lag.worstMs = Math.max(feed.lag.worstMs, Math.round(lateMs));
    if (feed.lag.missed >= MISSED_INTERVALS) {
      feed.warning = {
        until: (tick + LAG_HOLD_S) as Tick,
        lateMs: feed.lag.worstMs,
      };
      feed.lag = null;
    }
  }

  // [LAW:one-source-of-truth] What the follower that owns the session's
  // pointer last said of it, as the host handed it with who watches: none
  // while no follower owns it.
  pointerOf(sessionId: SessionId): Pointer | null {
    return this.feeds.get(sessionId)?.viewers.pointer ?? null;
  }

  // [LAW:nothing-unseen] What each lane of the session's frames is doing at
  // `tick`: its subscribers, the frames that went out to it in the last
  // second, and whether the session's pane is on a screen. Like every value
  // relative to now it is the draw's, and it changes nothing a feed wakes on.
  feedsOf(sessionId: SessionId, tick: Tick): LaneFeeds {
    const feed = this.feeds.get(sessionId);
    if (feed === undefined) return UNFOLLOWED_FEEDS;
    const since = tick - RATE_WINDOW_S;
    const { shown, lanes } = feed.viewers;
    return perLane((lane) => {
      const rate = feed.rates.get(lane);
      if (rate === undefined) return UNFOLLOWED;
      let fps = 0;
      for (const sent of rate) if (sent > since && sent <= tick) fps++;
      return { subscribers: lanes[lane]?.subscribers ?? 0, fps, shown };
    });
  }

  drawn(): number {
    return this.drawnTotal;
  }

  // The renderer's close: every feed ends, and says so.
  closeAll(tick: Tick): void {
    for (const feed of [...this.feeds.values()]) this.close(feed, tick);
  }

  private open(sessionId: SessionId, viewers: SessionViewers, tick: Tick) {
    const feed: Feed = {
      sessionId,
      viewers,
      lag: null,
      warning: null,
      inputs: Symbol(),
      schedule: { kind: "frame", next: tick, change: null },
      last: -Infinity as Tick,
      frame: null,
      rates: new Map(),
      opened: tick,
      summarizedAt: tick,
      drawn: 0,
      noView: 0,
      moving: 0,
      unseen: 0,
      failed: 0,
      evaluated: 0,
      cellBreaks: 0,
      woke: {
        data: 0,
        state: 0,
        reload: 0,
        visibility: 0,
        viewers: 0,
        interaction: 0,
      },
      coalesced: 0,
      lateness: durationHistogram(),
      unpin: this.deps.pin(sessionId),
    };
    this.feeds.set(sessionId, feed);
    this.keepRates(feed);
    this.deps.log(
      "info",
      `feed sid=${JSON.stringify(sessionId)} opened lanes=${lanesOf(viewers)}`,
    );
  }

  private close(feed: Feed, tick: Tick): void {
    this.feeds.delete(feed.sessionId);
    feed.unpin();
    this.summarize(feed, "closed", tick);
  }

  // A lane's rate is kept from its first subscriber joining to its last
  // leaving.
  private keepRates(feed: Feed): void {
    const { lanes } = feed.viewers;
    for (const lane of feed.rates.keys())
      if (lanes[lane] === undefined) feed.rates.delete(lane);
    for (const lane of Object.keys(lanes) as Lane[])
      if (!feed.rates.has(lane)) feed.rates.set(lane, []);
  }

  // [LAW:single-enforcer] The interval between scheduled frames, in
  // seconds: the moving period while its bar is on a screen, the still period
  // while it is not. Interaction can wake a visible feed immediately. An unseen feed draws
  // at most once a still period however often it is woken.
  private spacingOf(feed: Feed): number {
    const { moving, still } = this.deps.periods;
    return (feed.viewers.shown ? moving : still) / 1000;
  }

  private drawOne(
    feed: Feed,
    readings: Readings,
    prepare: PrepareDelivery,
  ): PushedFrame | null {
    const { at, tick } = readings;
    // A frame due for a change is drawn for that change's instant when the
    // due's wall reading falls just short of it.
    const change = feed.schedule.kind === "frame" ? feed.schedule.change : null;
    const drawAt =
      change !== null && change >= at && change - at <= TIMER_RESOLUTION_S
        ? change
        : at;
    // [LAW:no-ambient-temporal-coupling] Spending the host's admission must
    // not interrupt a feed that already started drawing from it.
    if (feed.viewers.startup && !feed.startup)
      feed.startup = new JuicedStartup(textHash(feed.sessionId));
    const drawn = this.deps.draw(
      feed.sessionId,
      paceOf(this.spacingOf(feed) * 1000),
      { at: drawAt, tick },
      this.following(feed.sessionId),
      this.feedsOf(feed.sessionId, tick),
      this.pointerOf(feed.sessionId),
      prepare,
      feed.inputs,
      feed.startup,
    );
    // [LAW:no-ambient-temporal-coupling] No view to draw: the feed waits until
    // the event that opens one wakes it. A frame not drawn spaces nothing.
    if (drawn === null) {
      clearLag(feed);
      feed.noView++;
      feed.schedule = { kind: "waiting", next: null };
      return null;
    }
    feed.last = tick;
    feed.drawn++;
    this.drawnTotal++;
    feed.evaluated += drawn.evaluated;
    feed.cellBreaks += drawn.cellBreaks;
    const before = feed.frame;
    const { frame } = drawn;
    if (drawn.failure !== null) {
      feed.failed++;
      // [LAW:nothing-unseen] A failing frame's render event is logged when its
      // failure first shows: one that keeps throwing the same way draws the
      // same bytes, and the summary counts it.
      if (!sameDraw(before, frame, "statusline"))
        this.deps.log(drawn.failure.level, drawn.failure.line);
    }
    for (const [lane, rate] of feed.rates)
      if (!sameDraw(before, frame, lane)) noteSent(rate, tick);
    feed.frame = frame;
    this.schedule(
      feed,
      frame.kind === "drawn" ? frame.bar.nextChange : Infinity,
      drawAt,
      tick,
    );
    return { session: feed.sessionId, frame };
  }

  // [LAW:no-ambient-temporal-coupling] The next frame falls due when the bar
  // next changes, measured from the instant this one was drawn for — no
  // sooner than the feed's spacing allows and no later than the still period
  // — so a 1 s beat is drawn once a second, for the moment it turns, and a
  // continuous effect at the moving rate. The span is a distance on the wall,
  // and the next frame's tick is this one's plus it, so a wall stepped
  // between two frames moves no schedule.
  // [LAW:dataflow-not-control-flow] One clamp over values: a still bar's next
  // change is Infinity, and an unseen bar's spacing is the still period.
  private schedule(
    feed: Feed,
    nextChange: number,
    drawAt: Instant,
    tick: Tick,
  ) {
    const { moving, still } = this.deps.periods;
    const until = (nextChange - drawAt) * 1000;
    const shownPeriod = Math.min(Math.max(until, moving), still);
    const { shown } = feed.viewers;
    if (shownPeriod < still && shown) feed.moving++;
    if (shownPeriod < still && !shown) feed.unseen++;
    const period = shown ? shownPeriod : still;
    if (period === still) clearLag(feed);
    feed.schedule = {
      kind: "frame",
      next: (tick + period / 1000) as Tick,
      ...(period < still && { movingMs: period }),
      change: Number.isFinite(nextChange) ? (nextChange as Instant) : null,
    };
  }

  // [LAW:nothing-unseen] A feed's frames are not render requests, so they
  // write no render event each: a feed says what it drew in a summary, when
  // it closes and once a minute while it runs. Who it was sent to is the
  // host's line.
  private summarize(feed: Feed, state: "running" | "closed", tick: Tick) {
    const seconds = tick - feed.opened;
    const achieved =
      seconds === 0 ? "-" : `${(feed.drawn / seconds).toFixed(1)}fps`;
    const histogram =
      state === "running"
        ? ""
        : ` latenessHistogram=${encodedOf(feed.lateness)}`;
    this.deps.log(
      "info",
      `feed sid=${JSON.stringify(feed.sessionId)} ${state} lanes=${lanesOf(feed.viewers)} for=${Math.round(seconds)}s drawn=${feed.drawn} noView=${feed.noView} moving=${feed.moving} unseen=${feed.unseen} failed=${feed.failed} ceiling=${paceOf(this.spacingOf(feed) * 1000)}fps achieved=${achieved} evaluated=${feed.evaluated} cellBreaks=${feed.cellBreaks} woke=${WAKE_CAUSES.map((cause) => `${cause}:${feed.woke[cause]}`).join(",")} coalesced=${feed.coalesced} lateness=${distributionOf(feed.lateness)}${histogram}`,
    );
    feed.summarizedAt = tick;
  }
}

function terminalDrawing({ shown, lanes }: SessionViewers): boolean {
  return shown && !!(lanes.pane?.drawing || lanes.statusline?.drawing);
}

function clearLag(feed: Feed): void {
  feed.lag = null;
  feed.warning = null;
}

// Note a frame going out to a lane at `tick`, keeping only the sends of the
// window ending there, so a lane holds at most one window's worth however long
// it runs.
export function noteSent(rate: Tick[], tick: Tick): void {
  const kept = rate.filter((sent) => sent > tick - RATE_WINDOW_S);
  rate.splice(0, rate.length, ...kept, tick);
}

const lanesOf = (viewers: SessionViewers): string =>
  Object.entries(viewers.lanes)
    .map(([lane, seen]) => `${lane}:${seen.subscribers}`)
    .join(",") || "-";
