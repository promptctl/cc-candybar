import type { DaemonLogger } from "../utils/logger.js";
import { type Animation, Timeline } from "@promptctl/rich-js";
import { effectiveName } from "../config/globals-fields.js";
import { SESSION_KEY_TO_SETTING } from "../config/setting-projections.js";
import { inForce, type EffectiveGlobals } from "../config/effective-globals.js";
import type { DslConfig } from "../config/dsl-types.js";
import { settingTable } from "../config/setting-table.js";
import type { SettingRow as Row } from "../config/setting-table.js";
import { configOptionDomains } from "../config/edit-chrome.js";
import { controlOptions } from "../config/setting-control.js";
import {
  DEAL_TRANSITION_KEY,
  SETTINGS_TRANSITION_KEY,
} from "../config/reserved-names.js";
import type { SessionId } from "../daemon/foundations/session-id.js";
import type { SessionStateRW } from "../renderer-interface/session-state.js";
import {
  readTransition,
  readDealTransition,
  heldRecord,
  dealOrigin,
  type DealTransition,
  type TransitionTrack,
  type SettingTrack,
  type DealTrack,
  type SettingsTransitions,
  type SettingsTransition,
} from "../renderer-interface/settings-transition.js";
import {
  dealReel,
  dealReelSeconds,
  reelSeconds,
  settingReel,
} from "../render/setting-reel.js";
import { originKey, type RenderOrigin } from "../config-hint.js";
import { noteFacts } from "../daemon/foundations/request-event.js";
import type { SettingsPresentation, SettingsReceipt } from "./verbs/index.js";
import type { SettingsSnapshot } from "./setting-drafts.js";
import type { PresentedFrames } from "./presented-frames.js";
import type { Instant, Readings } from "../utils/instant.js";
import { ANIMATION_SPEEDS } from "../themes/policy.js";

// The animation is relative to its own start and independent of any surface.
// Compile its option strip once per config and track.
interface ReelCatalogue {
  readonly domains: ReturnType<typeof configOptionDomains>;
  readonly reels: WeakMap<TransitionTrack, Animation<string> | null>;
}
const catalogues = new WeakMap<DslConfig, ReelCatalogue>();
function catalogueFor(config: DslConfig) {
  let catalogue = catalogues.get(config);
  if (!catalogue) {
    catalogue = { domains: configOptionDomains(config), reels: new WeakMap() };
    catalogues.set(config, catalogue);
  }
  return catalogue;
}

// [LAW:no-ambient-temporal-coupling] A session spin runs on the session's
// timeline, a deal on host ticks from its receipt: all that differs is a row.
interface TrackClock {
  seconds(): number;
  readonly start: number;
  strip(row: Row, domains: ReelCatalogue["domains"]): Animation<string> | null;
  place(reel: Animation<string>, session: Timeline): Animation<string>;
  now(at: number, tick: number): number;
}
const parses = (row: Row, value: string) => row.parse(value) !== null;

const sessionClock = (track: SettingTrack): TrackClock => ({
  seconds: () => reelSeconds(track),
  start: track.start,
  strip: (row, domains) => {
    const options = controlOptions(row.domain, domains);
    return options.length && parses(row, track.to)
      ? settingReel(track, options)
      : null;
  },
  place: (reel, session) => Timeline.run(session, reel),
  now: (at) => at,
});

const wallClock = (track: DealTrack): TrackClock => ({
  seconds: () => dealReelSeconds(track),
  start: track.received,
  strip: (row) =>
    [track.to, ...track.options].every((v) => parses(row, v))
      ? dealReel(track, track.options)
      : null,
  place: (reel) => reel,
  now: (_at, tick) => tick,
});

const clockOf = (track: TransitionTrack): TrackClock =>
  track.clock === "wall" ? wallClock(track) : sessionClock(track);

function reelFor(config: DslConfig, track: TransitionTrack) {
  const catalogue = catalogueFor(config);
  const known = catalogue.reels.get(track);
  if (known !== undefined) return known;
  const row = settingTable(config).rows.get(track.key);
  const clock = clockOf(track);
  const strip = row === undefined ? null : clock.strip(row, catalogue.domains);
  // [LAW:one-source-of-truth] Anchor the immutable strip once. Wall-clock
  // deals can be sampled directly by every renderer surface at any cadence.
  const reel = strip && Timeline.run(Timeline.play(clock.start), strip);
  catalogue.reels.set(track, reel);
  return reel;
}

function reelAt(config: DslConfig, track: TransitionTrack, session: Timeline) {
  const reel = reelFor(config, track);
  return reel && clockOf(track).place(reel, session);
}

// Once a deal has landed, subsequent frames can skip all placement lookups.
interface RecordEnd {
  readonly at: number;
  readonly roundedDown: boolean;
}
interface Spin {
  readonly tracks: readonly TransitionTrack[];
}
const recordEnds = new WeakMap<Spin, RecordEnd>();
function stillSpinning(record: Spin, time: number) {
  let end = recordEnds.get(record);
  if (!end) {
    end = { at: -Infinity, roundedDown: false };
    for (const track of record.tracks) {
      const { seconds, start } = clockOf(track);
      const duration = seconds();
      const at = start + duration;
      // At epoch precision the rounded sum can still be inside the final
      // hold. Resolve that boundary once, even for tied track deadlines.
      const roundedDown = at - start < duration;
      if (at > end.at || (at === end.at && roundedDown))
        end = { at, roundedDown };
    }
    recordEnds.set(record, end);
  }
  return time < end.at || (time === end.at && end.roundedDown);
}
// Resolve each displayed choice through its normal setting domain. Only tracks
// supply displayed values: a passing theme's defaults cannot change a shade
// whose committed value stayed the same.
export function shownGlobals(
  settled: EffectiveGlobals,
  shown: ReadonlyMap<string, string>,
  resolve: () => EffectiveGlobals,
): EffectiveGlobals {
  const keys = [...shown.keys()].flatMap((key) => {
    const name = SESSION_KEY_TO_SETTING.get(key);
    return name === undefined ? [] : [effectiveName(name)];
  });
  if (!keys.length) return settled;
  const sampled = resolve();
  return {
    ...settled,
    ...Object.fromEntries(keys.map((key) => [key, sampled[key]])),
    ...(keys.includes("preset") && {
      presetCustomized: sampled.presetCustomized,
    }),
  };
}

export function settingsFrame(
  config: DslConfig,
  records: SettingsTransitions,
  clock: Timeline,
  { at, tick }: Readings,
  values: () => ReadonlyMap<string, string | null>,
) {
  const { session, deal } = records;
  const spinning = (record: Spin | null, now: number) =>
    record !== null && stillSpinning(record, now) ? record.tracks : [];
  const sessionTracks = spinning(session, Timeline.at(clock, at));
  const dealTracks = spinning(deal, tick);
  if (!sessionTracks.length && !dealTracks.length) return null;
  const visible = values();
  const tickClock = { playing: true, origin: at, time: tick, rate: 1 } as const;
  const sample = (tracks: readonly TransitionTrack[], now: number) =>
    tracks.flatMap((track) => {
      const reel =
        visible.get(track.key) === track.to && reelAt(config, track, clock);
      const next = reel ? reel.validUntil(now) : Infinity;
      return reel && Number.isFinite(next)
        ? [{ key: track.key, value: reel.at(now), next, reel }]
        : [];
    });
  const sessions = sample(sessionTracks, at);
  const deals = sample(dealTracks, tick);
  const shown = new Map([...sessions, ...deals].map((s) => [s.key, s.value]));
  // [LAW:single-enforcer] The frame API takes wall deadlines. Project just
  // the earliest monotonic edge back to its first representable wall instant.
  const earliest = deals.reduce<(typeof deals)[number] | null>(
    (best, d) => (best !== null && best.next <= d.next ? best : d),
    null,
  );
  const validUntil = Math.min(
    ...sessions.map((s) => s.next),
    earliest ? Timeline.run(tickClock, earliest.reel).validUntil(at) : Infinity,
  );
  return shown.size
    ? {
        shown,
        usesSessionClock: sessions.length > 0,
        usesDealClock: deals.length > 0,
        validFrom: at,
        validUntil,
      }
    : null;
}

export function observeTransition(
  store: SessionStateRW,
  frames: PresentedFrames,
  session: SessionId,
  origin: RenderOrigin,
  snapshot: () => SettingsSnapshot,
  { received, record }: SettingsReceipt,
  readings: Readings,
  hostClock: string | undefined,
  animate: boolean,
  log: DaemonLogger,
  ruleSeeds?: ReadonlyMap<string, string>,
) {
  const raw = store.get(session, SETTINGS_TRANSITION_KEY);
  const rawDeal = store.get(session, DEAL_TRANSITION_KEY);
  if (!animate && raw === null && rawDeal === null) {
    noteFacts(record, { reel: "none" });
    return undefined;
  }
  const id = originKey(origin);
  const scope = dealOrigin(id, hostClock);
  const oldDeal = heldRecord(readDealTransition(rawDeal), log);
  const prior = heldRecord(readTransition(raw), log);
  const previous = prior?.origin === id ? prior : null;
  const wall = (readings.at - (readings.tick - received)) as Instant;
  // [LAW:no-ambient-temporal-coupling] Only accepted motion establishes a
  // cadence. A new follower, a passive request or a pending frame cannot.
  const { renderer, fps, source } = frames.cadence(session);
  const { config, globals, values: before } = snapshot();
  const initial = inForce(globals, renderer);
  const held = frames.effects(session, previous?.clock);
  const clock = held.timelineAtReceipt(
    wall,
    () => ANIMATION_SPEEDS[initial.animationSpeed],
  );
  const start = Timeline.at(clock, wall);
  const alive = [
    ...(previous?.tracks ?? []),
    ...(oldDeal?.origin === scope ? oldDeal.tracks : []),
  ].filter((track) => {
    const own = clockOf(track);
    return own.now(start, received) - own.start < own.seconds();
  });
  // A step holds for a whole refresh of the last display to show motion.
  const sessionHold = clock.playing ? clock.rate / fps : 0;
  // [LAW:nothing-unseen] The click owns the timing evidence. Its commit
  // can land in a later turn and can itself change the transitions switch.
  noteFacts(record, {
    reel: animate ? "requested" : "maintain",
    reelRenderer: renderer,
    reelCadence: source,
    reelFps: String(fps),
    reelRate: String(clock.rate),
    reelMinHold: String(sessionHold),
    reelTransitionsAtReceipt: String(initial.transitions),
  });
  const present = (
    change: SettingsPresentation,
    { globals, values }: SettingsSnapshot,
    reselected: readonly string[],
    dealt: ReadonlyMap<string, readonly string[]>,
  ) => {
    const { transitions } = inForce(globals, renderer);
    const tracks = new Map(transitions ? alive.map((t) => [t.key, t]) : []);
    const choices = [...change.changes];
    for (const key of reselected) {
      const value = values.get(key) ?? null;
      if (dealt.has(key)) choices.push({ key, before: value, after: value });
      else tracks.delete(key);
    }
    for (const { key, before, after } of choices) {
      const outgoing = tracks.get(key);
      tracks.delete(key);
      if (!transitions || !animate || after === null) continue;
      const spun =
        outgoing?.to === before
          ? reelAt(config, outgoing, clock)?.at(
              clockOf(outgoing).now(wall, received),
            )
          : undefined;
      const from = spun ?? before ?? ruleSeeds?.get(key);
      const endpoints = { key, to: after, received };
      let track: TransitionTrack;
      const options = dealt.get(key);
      if (options !== undefined) {
        // Ticks from a different host process cannot date a saved receipt.
        // Hosts predating clock identity keep their committed deal destinations.
        if (scope === null || !options.includes(after)) continue;
        track = { ...endpoints, from, clock: "wall", start: wall, options };
      } else {
        if (from === undefined || from === after || !clock.playing) continue;
        track = { ...endpoints, from, start, minHold: sessionHold };
      }
      if (reelFor(config, track)) tracks.set(key, track);
    }
    const all = [...tracks.values()];
    const sessions = all.filter((track) => track.clock !== "wall");
    const deals = all.filter((track) => track.clock === "wall");
    // [LAW:locality-or-seam] A generic reel remains a readable legacy record,
    // even alongside an independent deal. The config holds both destinations.
    const keep = (
      key: string,
      was: string | null,
      record: SettingsTransition | DealTransition | null,
    ) => {
      const serialized = record && JSON.stringify(record);
      if (was === serialized) return;
      if (serialized === null) store.clear(session, key);
      else store.set(session, key, serialized);
    };
    keep(
      SETTINGS_TRANSITION_KEY,
      raw,
      sessions.length && clock.playing
        ? { origin: id, clock, tracks: sessions }
        : null,
    );
    keep(
      DEAL_TRANSITION_KEY,
      rawDeal,
      deals.length && scope !== null ? { origin: scope, tracks: deals } : null,
    );
  };
  return { before, present };
}
