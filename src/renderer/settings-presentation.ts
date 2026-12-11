import { type Animation, Timeline } from "@promptctl/rich-js";
import { SESSION_KEY_TO_SETTING } from "../config/setting-projections.js";
import {
  resolveEffectiveGlobals,
  type EffectiveGlobals,
} from "../config/effective-globals.js";
import type { DslConfig } from "../config/dsl-types.js";
import { dealOptions, settingTable } from "../config/setting-table.js";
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
  dealOrigin,
  type DealTransition,
  type TransitionTrack,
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
import type { SettingsPresentation } from "./verbs/index.js";
import type { PresentedFrames } from "./presented-frames.js";
import type { Instant, Readings, Tick } from "../utils/instant.js";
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

function reelFor(config: DslConfig, track: TransitionTrack) {
  const catalogue = catalogueFor(config);
  const known = catalogue.reels.get(track);
  if (known !== undefined) return known;
  const row = settingTable(config).rows.get(track.key);
  const options =
    track.clock === "wall"
      ? track.options
      : row && controlOptions(row.domain, catalogue.domains);
  const strip =
    row &&
    options?.length &&
    row.parse(track.to) !== null &&
    (track.clock !== "wall" ||
      options.every((option) => row.parse(option) !== null))
      ? track.clock === "wall"
        ? dealReel(track, options)
        : settingReel(track, options)
      : null;
  // [LAW:one-source-of-truth] Anchor the immutable strip once. Wall-clock
  // deals can be sampled directly by every renderer surface at any cadence.
  const reel = strip && Timeline.run(Timeline.play(startOf(track)), strip);
  catalogue.reels.set(track, reel);
  return reel;
}

// [LAW:no-ambient-temporal-coupling] The receipt and every subsequent frame
// (including one on a fresh renderer) interpret a start in its own domain.
const secondsOf = (track: TransitionTrack) =>
  track.clock === "wall" ? dealReelSeconds(track) : reelSeconds(track);

const startOf = (track: TransitionTrack) =>
  track.clock === "wall" ? track.received : track.start;

function reelAt(config: DslConfig, track: TransitionTrack, session: Timeline) {
  const reel = reelFor(config, track);
  return reel && track.clock !== "wall" ? Timeline.run(session, reel) : reel;
}

// Once a deal has landed, subsequent frames can skip all placement lookups.
interface RecordEnd {
  readonly at: number;
  readonly roundedDown: boolean;
}
const recordEnds = new WeakMap<
  SettingsTransition | DealTransition,
  RecordEnd
>();
function stillSpinning(
  record: SettingsTransition | DealTransition,
  time: number,
) {
  let end = recordEnds.get(record);
  if (!end) {
    end = { at: -Infinity, roundedDown: false };
    for (const track of record.tracks) {
      const duration = secondsOf(track);
      const start = startOf(track);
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
    return name === undefined ? [] : [name];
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
  const active = [
    ...(session && stillSpinning(session, Timeline.at(clock, at))
      ? [session]
      : []),
    ...(deal && stillSpinning(deal, tick) ? [deal] : []),
  ];
  if (!active.length) return null;
  const visible = values();
  const shown = new Map<string, string>();
  let usesSessionClock = false;
  let validUntil = Infinity;
  let nextDealTick = Infinity;
  let nextDeal: Animation<string> | undefined;
  for (const record of active)
    for (const track of record.tracks) {
      if (visible.get(track.key) !== track.to) continue;
      const reel = reelAt(config, track, clock);
      if (!reel) continue;
      const now = track.clock === "wall" ? tick : at;
      const next = reel.validUntil(now);
      if (!Number.isFinite(next)) continue;
      shown.set(track.key, reel.at(now));
      if (track.clock !== "wall") {
        usesSessionClock = true;
        validUntil = Math.min(validUntil, next);
      } else if (next < nextDealTick) {
        nextDealTick = next;
        nextDeal = reel;
      }
    }
  // [LAW:single-enforcer] The frame API takes wall deadlines. Project just
  // the earliest monotonic edge back to its first representable wall instant.
  if (nextDeal) {
    const tickClock = {
      playing: true,
      origin: at,
      time: tick,
      rate: 1,
    } as const;
    validUntil = Math.min(
      validUntil,
      Timeline.run(tickClock, nextDeal).validUntil(at),
    );
  }
  return shown.size
    ? {
        shown,
        usesSessionClock,
        usesDealClock: !!nextDeal,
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
  configFor: () => DslConfig,
  received: Tick,
  readings: Readings,
  hostClock: string | undefined,
  animate: boolean,
  ruleSeeds?: ReadonlyMap<string, string>,
) {
  const raw = store.get(session, SETTINGS_TRANSITION_KEY);
  const rawDeal = store.get(session, DEAL_TRANSITION_KEY);
  if (!animate && raw === null && rawDeal === null) return undefined;
  const id = originKey(origin);
  const scope = dealOrigin(id, hostClock);
  const oldDeal = readDealTransition(rawDeal);
  const prior = readTransition(raw);
  const previous = prior?.origin === id ? prior : null;
  const wall = (readings.at - (readings.tick - received)) as Instant;
  const held = frames.effects(session, previous?.clock);
  // A cold renderer has no evidence of a drawing feed. Its first click uses
  // the polled native bar's effective speed from the same layers as a draw.
  const clock = held.timelineAtReceipt(wall, () => {
    const globals = resolveEffectiveGlobals(
      configFor(),
      (key) => store.get(session, key),
      () => false,
    );
    return ANIMATION_SPEEDS[globals.nativeSpeed];
  });
  const start = Timeline.at(clock, wall);
  const alive = [
    ...(previous?.tracks ?? []),
    ...(oldDeal?.origin === scope ? oldDeal.tracks : []),
  ].filter(
    (track) =>
      (track.clock === "wall" ? received : start) - startOf(track) <
      secondsOf(track),
  );
  // The accepted frame's renderer determines the cadence. A polled native bar
  // needs a visible hold at 1 Hz. Both surfaces subsequently sample that strip.
  const config = configFor();
  const sessionHold = clock.playing
    ? clock.rate / frames.drawingFps(session)
    : 0;
  return (
    change: SettingsPresentation,
    values: ReadonlyMap<string, string | null>,
    reselected: readonly string[],
    dealt: ReadonlyMap<string, readonly string[] | undefined>,
  ) => {
    const tracks = new Map(alive.map((track) => [track.key, track]));
    const transitions = values.get("transitions") === "true";
    if (!transitions) tracks.clear();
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
      const reel =
        outgoing && outgoing.to === before && reelAt(config, outgoing, clock);
      const from =
        (reel
          ? reel.at(outgoing?.clock === "wall" ? received : wall)
          : before) ?? ruleSeeds?.get(key);
      const endpoints = { key, to: after, received };
      let track: TransitionTrack;
      if (dealt.has(key)) {
        // Ticks from a different host process cannot date a saved receipt.
        // Hosts predating clock identity keep their committed deal destinations.
        if (scope === null) continue;
        const signed = dealt.get(key);
        if (signed && !signed.includes(after)) continue;
        const row = settingTable(config).rows.get(key);
        const offered =
          signed ?? (row && dealOptions(row, catalogueFor(config).domains));
        if (!offered?.length) continue;
        // Implied changes can land on a legal custom value. Keep that extra
        // member on the recorded strip so a new config cannot reorder a spin.
        const options = offered.includes(after) ? offered : [after, ...offered];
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
}
