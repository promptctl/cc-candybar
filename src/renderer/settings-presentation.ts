import { type Animation, Timeline } from "@promptctl/rich-js";
import type { DslConfig } from "../config/dsl-types.js";
import { settingTable } from "../config/setting-table.js";
import { configOptionDomains } from "../config/edit-chrome.js";
import { controlOptions } from "../config/setting-control.js";
import { SETTINGS_TRANSITION_KEY } from "../config/reserved-names.js";
import type { SessionId } from "../daemon/foundations/session-id.js";
import type { SessionStateRW } from "../renderer-interface/session-state.js";
import {
  readTransition,
  type SettingTrack,
  type SettingsTransition,
} from "../renderer-interface/settings-transition.js";
import {
  onSessionClock,
  REEL_SECONDS,
  settingReel,
} from "../render/setting-reel.js";
import { originKey, type RenderOrigin } from "../config-hint.js";
import type { SettingsPresentation } from "./verbs/index.js";
import type { PresentedFrames } from "./presented-frames.js";
import type { Instant, Readings, Tick } from "../utils/instant.js";

// The animation is relative to its own start and independent of any surface.
// Compile its option strip once per config and track.
interface ReelCatalogue {
  readonly domains: ReturnType<typeof configOptionDomains>;
  readonly strips: WeakMap<SettingTrack, Animation<string> | null>;
}
const catalogues = new WeakMap<DslConfig, ReelCatalogue>();
function stripFor(config: DslConfig, track: SettingTrack) {
  let catalogue = catalogues.get(config);
  if (!catalogue) {
    catalogue = { domains: configOptionDomains(config), strips: new WeakMap() };
    catalogues.set(config, catalogue);
  }
  const known = catalogue.strips.get(track);
  if (known !== undefined) return known;
  const row = settingTable(config).rows.get(track.key);
  const options = row && controlOptions(row.domain, catalogue.domains);
  const strip =
    row && options?.length && row.parse(track.to) !== null
      ? settingReel(track, options)
      : null;
  catalogue.strips.set(track, strip);
  return strip;
}

// A landed record can remain in session storage until the next write. Its
// settled frames need only one time comparison, even for a whole preset.
const recordEnds = new WeakMap<SettingsTransition, number>();
function endsAt(record: SettingsTransition) {
  const cached = recordEnds.get(record);
  if (cached !== undefined) return cached;
  const end = record.tracks.reduce(
    (latest, t) => Math.max(latest, t.start + REEL_SECONDS),
    -Infinity,
  );
  recordEnds.set(record, end);
  return end;
}
export function settingsFrame(
  config: DslConfig,
  record: SettingsTransition,
  clock: Timeline,
  at: Instant,
  values: () => ReadonlyMap<string, string | null>,
) {
  const time = Timeline.at(clock, at);
  if (time >= endsAt(record)) return null;
  const visible = values();
  const shown = new Map<string, string>();
  let validUntil = Infinity;
  for (const track of record.tracks) {
    if (
      time >= track.start + REEL_SECONDS ||
      visible.get(track.key) !== track.to
    )
      continue;
    const strip = stripFor(config, track);
    if (!strip) continue;
    const reel = onSessionClock(clock, track.start, strip);
    const next = reel.validUntil(at);
    if (Number.isFinite(next)) {
      shown.set(track.key, reel.at(at));
      validUntil = Math.min(validUntil, next);
    }
  }
  return shown.size ? { shown, validFrom: at, validUntil } : null;
}

export function observeTransition(
  store: SessionStateRW,
  frames: PresentedFrames,
  session: SessionId,
  origin: RenderOrigin,
  configFor: () => DslConfig,
  received: Tick,
  readings: Readings,
  animate: boolean,
) {
  const raw = store.get(session, SETTINGS_TRANSITION_KEY);
  if (!animate && raw === null) return undefined;
  const id = originKey(origin);
  const prior = readTransition(raw);
  const previous = prior?.origin === id ? prior : null;
  const clock = frames.effects(session, previous?.clock).timeline;
  if (!clock.playing) return undefined;
  const wall = (readings.at - (readings.tick - received)) as Instant;
  const start = Timeline.at(clock, wall);
  const alive =
    previous?.tracks.filter((t) => t.start + REEL_SECONDS > start) ?? [];
  if (!animate && !alive.length) return undefined;
  // The accepted frame's renderer determines the cadence. A polled native bar
  // needs a visible hold at 1 Hz. Both surfaces subsequently sample that strip.
  const config = configFor();
  const minHold = clock.rate / frames.drawingFps(session);
  const slotNames = frames.slotNames(session, config);
  return (
    change: SettingsPresentation,
    values: ReadonlyMap<string, string | null>,
  ) => {
    const tracks = new Map(alive.map((track) => [track.key, track]));
    const transitions = values.get("transitions") === "true";
    if (!transitions) tracks.clear();
    for (const { key, before, after } of change.changes) {
      const outgoing = tracks.get(key);
      tracks.delete(key);
      if (!transitions || !animate || after === null) continue;
      const strip =
        outgoing && outgoing.to === before && stripFor(config, outgoing);
      const from =
        strip && outgoing
          ? onSessionClock(clock, outgoing.start, strip).at(wall)
          : (before ?? slotNames?.get(key));
      if (from === undefined || from === after) continue;
      const track = { key, from, to: after, start, received, minHold };
      if (stripFor(config, track)) tracks.set(key, track);
    }
    if (tracks.size) {
      const next: SettingsTransition = {
        origin: id,
        clock,
        tracks: [...tracks.values()],
      };
      const serialized = JSON.stringify(next);
      if (serialized !== raw)
        store.set(session, SETTINGS_TRANSITION_KEY, serialized);
    } else if (raw !== null) store.clear(session, SETTINGS_TRANSITION_KEY);
  };
}
