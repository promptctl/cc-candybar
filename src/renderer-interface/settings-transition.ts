// A renderer can resume the last transition using just the session handoff.
// Each track measures its age on the same animation clock as the frame.
import type { Timeline } from "@promptctl/rich-js";
import { isPlainObject } from "../config/loader/validate-core.js";
import type { Tick } from "../utils/instant.js";

export interface SettingTrack {
  readonly key: string;
  readonly from: string;
  readonly to: string;
  readonly received: Tick;
  readonly start: number;
  readonly minHold: number;
}
export interface SettingsTransition {
  readonly origin: string;
  readonly clock: Extract<Timeline, { playing: true }>;
  readonly tracks: readonly SettingTrack[];
}

export const sameClock = (
  left: Timeline | undefined,
  right: SettingsTransition["clock"],
): boolean =>
  left?.playing === true &&
  left.rate === right.rate &&
  left.origin === right.origin &&
  left.time === right.time;

// Speed changes can checkpoint the same tracks several times while other
// frames are in flight. Only the click's origin and tracks identify the spin.
export const sameTracks = (
  a: SettingsTransition,
  b: SettingsTransition,
): boolean =>
  a.origin === b.origin &&
  a.tracks.length === b.tracks.length &&
  a.tracks.every((left, i) => {
    const right = b.tracks[i]!;
    return (
      left.key === right.key &&
      left.received === right.received &&
      left.start === right.start &&
      left.from === right.from &&
      left.to === right.to &&
      left.minHold === right.minHold
    );
  });
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function isTrack(track: unknown): track is SettingTrack {
  return (
    isPlainObject(track) &&
    typeof track.key === "string" &&
    track.key.length > 0 &&
    typeof track.from === "string" &&
    typeof track.to === "string" &&
    track.from !== track.to &&
    finite(track.start) &&
    finite(track.received) &&
    finite(track.minHold) &&
    track.minHold > 0 &&
    Number.isFinite(2 * track.minHold)
  );
}

function isTransition(record: unknown): record is SettingsTransition {
  if (!isPlainObject(record)) return false;
  const { origin, clock, tracks } = record;
  return (
    typeof origin === "string" &&
    isPlainObject(clock) &&
    clock.playing === true &&
    finite(clock.origin) &&
    finite(clock.time) &&
    finite(clock.rate) &&
    clock.rate > 0 &&
    Array.isArray(tracks) &&
    tracks.length > 0 &&
    tracks.every(isTrack) &&
    new Set(tracks.map((track) => track.key)).size === tracks.length
  );
}
export function readTransition(raw: string | null): SettingsTransition | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isTransition(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
