// [LAW:locality-or-seam] The normalized hook section bundle and reusable wire
// readers shared by built-in agent hook profiles.

import {
  field,
  openFields,
  number,
  optional,
  readOr,
  type Read,
} from "../renderer-interface/wire-read.js";
import { ABSENT, failed, ok, type Outcome } from "../utils/outcome.js";
import type {
  HookContextWindow,
  HookCostMetrics,
  HookRateWindow,
  HookUsage,
} from "../utils/claude.js";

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

export const orNull =
  <T>(read: Read<T>): Read<T | null> =>
  (value) =>
    value === null ? null : read(value);

// [LAW:types-are-the-program] What sits at `key` of a section the host agent
// may leave out or send as null: null for either, as JSON writers spell an
// absent section both ways.
export const within =
  <T>(key: string, read: Read<T>): Read<T | null> =>
  (value) => {
    const section = openFields(value);
    return section[key] === undefined || section[key] === null
      ? null
      : field(section, key, read);
  };

export const readTotalCost: Read<number> = (value) =>
  field(openFields(value), "total_cost_usd", number);

export const readCostMetrics: Read<HookCostMetrics> = (value) => {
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

export const readContextWindow: Read<HookContextWindow | null> = (value) => {
  const window = openFields(value);
  const size = field(window, "context_window_size", number);
  // A non-positive context window size means the window size is unknown (e.g.
  // before a model/conversation is active). Treat as absent so downstream
  // ratio math never divides by zero or invents a fake percentage.
  if (size <= 0) return null;
  return {
    context_window_size: size,
    ...optional(window, "used_percentage", orNull(number)),
    ...optional(window, "remaining_percentage", orNull(number)),
    ...optional(window, "current_usage", orNull(readUsage)),
  };
};

export const readRateWindow: Read<HookRateWindow> = (value) => {
  const window = openFields(value);
  return {
    used_percentage: field(window, "used_percentage", number),
    resets_at: field(window, "resets_at", number),
  };
};

// [LAW:no-silent-failure] A section that is not the shape the agent
// documents is a `parse` failure naming the field and what was there, never
// read as absent.
export function readingOf<T>(
  hook: unknown,
  read: Read<T | null>,
  sourceLabel: string,
): Outcome<T> {
  return readOr(
    (value) => {
      const section = read(value);
      return section === null ? ABSENT : ok(section);
    },
    hook,
    (unread) => failed(`${sourceLabel}: ${unread.message}`, "parse"),
  );
}
