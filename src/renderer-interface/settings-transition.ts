// A renderer can resume the last transition using just the session handoff.
// Each track carries the time domain of its start.
import type { Timeline } from "@promptctl/rich-js";
import { isPlainObject } from "../config/loader/validate-core.js";
import type { Instant, Tick } from "../utils/instant.js";

interface TrackChoices {
  readonly key: string;
  readonly to: string;
  readonly received: Tick;
  readonly start: number;
}

// [LAW:types-are-the-program] The wall instant stays readable by older
// renderers. A clock-identified deal measures elapsed seconds from received.
// Existing untagged records carry a session-time start and cadence.
export interface SettingTrack extends TrackChoices {
  readonly from: string;
  readonly clock?: "session";
  readonly minHold: number;
}
export interface DealTrack extends TrackChoices {
  readonly clock: "wall";
  readonly start: Instant;
  // A rule can have no signed prior choice on a cold click. The deal's
  // seeded strip needs only its address, receipt and destination.
  readonly from?: string;
  // The ordered strip offered by the signed click.
  readonly options: readonly string[];
}
export type TransitionTrack = SettingTrack | DealTrack;
export interface SettingsTransition {
  readonly origin: string;
  readonly clock: Extract<Timeline, { playing: true }>;
  readonly tracks: readonly SettingTrack[];
}

export interface DealTransition {
  readonly origin: string;
  readonly tracks: readonly DealTrack[];
}

export interface SettingsTransitions {
  readonly session: SettingsTransition | null;
  readonly deal: DealTransition | null;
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

function isChoices(track: unknown): track is TrackChoices {
  return (
    isPlainObject(track) &&
    typeof track.key === "string" &&
    track.key.length > 0 &&
    typeof track.to === "string" &&
    finite(track.start) &&
    finite(track.received)
  );
}

function isTrack(track: unknown): track is SettingTrack {
  return (
    isChoices(track) &&
    "from" in track &&
    typeof track.from === "string" &&
    track.from !== track.to &&
    (!("clock" in track) || track.clock === "session") &&
    "minHold" in track &&
    finite(track.minHold) &&
    track.minHold > 0 &&
    Number.isFinite(2 * track.minHold)
  );
}

function isDealTrack(track: unknown): track is DealTrack {
  return (
    isChoices(track) &&
    "clock" in track &&
    track.clock === "wall" &&
    (!("from" in track) || typeof track.from === "string") &&
    // [LAW:parse-dont-validate] A deal without its strip cannot spin, so a
    // record that carries one is no deal this build reads.
    "options" in track &&
    Array.isArray(track.options) &&
    track.options.every((option) => typeof option === "string") &&
    track.options.includes(track.to) &&
    new Set(track.options).size === track.options.length
  );
}

function hasTracks<T extends TrackChoices>(
  record: unknown,
  isTrack: (track: unknown) => track is T,
): record is { origin: string; tracks: T[] } {
  return (
    isPlainObject(record) &&
    typeof record.origin === "string" &&
    Array.isArray(record.tracks) &&
    record.tracks.length > 0 &&
    record.tracks.every(isTrack) &&
    new Set(record.tracks.map((t) => t.key)).size === record.tracks.length
  );
}

function isTransition(record: unknown): record is SettingsTransition {
  if (!hasTracks(record, isTrack) || !("clock" in record)) return false;
  const { clock } = record;
  return (
    isPlainObject(clock) &&
    clock.playing === true &&
    finite(clock.origin) &&
    finite(clock.time) &&
    finite(clock.rate) &&
    clock.rate > 0
  );
}

// A stored record: none, one this build reads, or one it cannot, with why.
export type RecordRead<T> =
  | { readonly kind: "none" }
  | { readonly kind: "read"; readonly record: T }
  | { readonly kind: "unreadable"; readonly reason: string };

function readRecord<T>(
  raw: string | null,
  accepts: (value: unknown) => value is T,
  what: string,
): RecordRead<T> {
  if (raw === null) return { kind: "none" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { kind: "unreadable", reason: `${what} is not JSON: ${String(e)}` };
  }
  return accepts(parsed)
    ? { kind: "read", record: parsed }
    : { kind: "unreadable", reason: `${what} is no record this build reads` };
}
export const readTransition = (raw: string | null) =>
  readRecord(raw, isTransition, "the settings transition");
export const readDealTransition = (raw: string | null) =>
  readRecord(
    raw,
    (value): value is DealTransition => hasTracks(value, isDealTrack),
    "the deal transition",
  );

// [LAW:no-silent-failure] The record a reader holds. An unreadable one is a
// defect in the daemon's own reading: said in its log, and held as none.
export function heldRecord<T>(
  read: RecordRead<T>,
  log: (level: "warn", message: string) => void,
): T | null {
  switch (read.kind) {
    case "none":
      return null;
    case "read":
      return read.record;
    case "unreadable":
      log("warn", read.reason);
      return null;
  }
}

// [LAW:locality-or-seam] The clock and config together identify a resumable
// deal. JSON escapes the config origin's NUL separators, so a renderer that
// understands only wall-time deals can retain this record but never play it.
export const dealOrigin = (origin: string, hostClock: string | undefined) =>
  hostClock === undefined ? null : JSON.stringify([hostClock, origin]);
