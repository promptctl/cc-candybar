// The sections of Claude Code's hook payload the program reads, whose shapes
// its declaration states (src/utils/claude.ts), and their one reader. A
// template still reads the hook as Claude Code sent it (CheckedHookData), so
// a field Claude Code adds reaches it unparsed.
//
// [LAW:parse-dont-validate] Each process reads them once, where it takes a
// request, into an outcome: what Claude Code sent, `absent` where it sent
// none, or the `parse` failure that names the field. The host reads them for
// its sightings and a renderer for what it draws, each by its own build's
// reader, so how the bar reads Claude Code's hook never crosses the wire.
// Nothing inland reads a section again.

import {
  field,
  openFields,
  number,
  optional,
  WireUnread,
  type Read,
} from "../../renderer-interface/wire-read.js";
import { ABSENT, failed, ok, type Outcome } from "../../utils/outcome.js";
import type {
  HookContextWindow,
  HookCostMetrics,
  HookRateWindow,
  HookUsage,
} from "../../utils/claude.js";

// [LAW:locality-or-seam] What the hook says, as each reader reads it: the
// cost apart from the cost's durations and line counts, and each rate-limit
// window apart from the other, so a field one reader does not read never
// fails another.
export interface HookSections {
  readonly totalCostUsd: Outcome<number>;
  readonly costMetrics: Outcome<HookCostMetrics>;
  readonly contextWindow: Outcome<HookContextWindow>;
  readonly fiveHour: Outcome<HookRateWindow>;
  readonly sevenDay: Outcome<HookRateWindow>;
}

const orNull =
  <T>(read: Read<T>): Read<T | null> =>
  (value) =>
    value === null ? null : read(value);

// [LAW:types-are-the-program] What sits at `key` of a section Claude Code
// may leave out or send as null: null for either, as JSON writers spell an
// absent section both ways.
const within =
  <T>(key: string, read: Read<T>): Read<T | null> =>
  (value) => {
    const section = openFields(value);
    return section[key] === undefined || section[key] === null
      ? null
      : field(section, key, read);
  };

const readTotalCost: Read<number> = (value) =>
  field(openFields(value), "total_cost_usd", number);

const readCostMetrics: Read<HookCostMetrics> = (value) => {
  const cost = openFields(value);
  return {
    total_duration_ms: field(cost, "total_duration_ms", number),
    total_api_duration_ms: field(cost, "total_api_duration_ms", number),
    total_lines_added: field(cost, "total_lines_added", number),
    total_lines_removed: field(cost, "total_lines_removed", number),
  };
};

const readUsage: Read<HookUsage> = (value) => {
  const usage = openFields(value);
  return {
    input_tokens: field(usage, "input_tokens", number),
    cache_creation_input_tokens: field(
      usage,
      "cache_creation_input_tokens",
      number,
    ),
    cache_read_input_tokens: field(usage, "cache_read_input_tokens", number),
  };
};

const readContextWindow: Read<HookContextWindow> = (value) => {
  const window = openFields(value);
  return {
    context_window_size: field(window, "context_window_size", number),
    ...optional(window, "used_percentage", orNull(number)),
    ...optional(window, "remaining_percentage", orNull(number)),
    ...optional(window, "current_usage", orNull(readUsage)),
  };
};

const readRateWindow: Read<HookRateWindow> = (value) => {
  const window = openFields(value);
  return {
    used_percentage: field(window, "used_percentage", number),
    resets_at: field(window, "resets_at", number),
  };
};

// [LAW:no-silent-failure] A section that is not the shape Claude Code
// documents is a `parse` failure naming the field and what was there, never
// read as absent.
function readingOf<T>(hook: unknown, read: Read<T | null>): Outcome<T> {
  try {
    const value = read(hook);
    return value === null ? ABSENT : ok(value);
  } catch (thrown) {
    if (!(thrown instanceof WireUnread)) throw thrown;
    return failed(`Claude Code's hook data: ${thrown.message}`, "parse");
  }
}

// [LAW:single-enforcer] The one parse of the sections, from the hook as its
// client sent it.
export function hookSectionsOf(hook: unknown): HookSections {
  return {
    totalCostUsd: readingOf(hook, within("cost", readTotalCost)),
    costMetrics: readingOf(hook, within("cost", readCostMetrics)),
    contextWindow: readingOf(hook, within("context_window", readContextWindow)),
    fiveHour: readingOf(
      hook,
      within("rate_limits", within("five_hour", readRateWindow)),
    ),
    sevenDay: readingOf(
      hook,
      within("rate_limits", within("seven_day", readRateWindow)),
    ),
  };
}

// [LAW:no-silent-failure] What the bar says of the sections the checkpoint
// could not read, one line each, or null when it read all it was sent. A
// section two readings read fails both with one reason, said once.
export const hookSectionsError = (sections: HookSections): string | null =>
  [
    ...new Set(
      Object.values(sections).flatMap((section: Outcome<unknown>) =>
        section.kind === "failed" ? [section.reason] : [],
      ),
    ),
  ].join("\n") || null;
