// The sections of Claude Code's hook payload the code reads past the
// checkpoint, each parsed where it is read. The host passes them on as Claude
// Code sent them (CheckedHookData), so a reader takes only the fields it
// uses, and a field Claude Code adds to a section changes nothing here.
//
// [LAW:no-silent-failure] A section Claude Code sent that is not the shape
// its reader takes is a `parse` failure with the field and what was there,
// never read as absent: the reading over it fails, and the bar lists it.

import type { CheckedHookData } from "../renderer-interface/request-context.js";
import {
  field,
  fields,
  number,
  optional,
  WireUnread,
  type Read,
} from "../renderer-interface/wire-read.js";
import { ABSENT, failed, ok, type Outcome } from "./outcome.js";

// [LAW:single-enforcer] The one read of a section: absent when the hook
// leaves it out, else what its reader makes of it.
function sectionOf<T>(
  hook: CheckedHookData,
  key: string,
  read: Read<T>,
): Outcome<T> {
  if (hook[key] === undefined) return ABSENT;
  try {
    return ok(field(hook, key, read));
  } catch (thrown) {
    if (!(thrown instanceof WireUnread)) throw thrown;
    return failed(`Claude Code's hook data: ${thrown.message}`, "parse");
  }
}

// A number Claude Code documents as present but sends as null until it has
// one; absent reads the same.
const numberOrNull = (
  object: Readonly<Record<string, unknown>>,
  key: string,
): number | null =>
  object[key] === undefined || object[key] === null
    ? null
    : field(object, key, number);

export interface HookCost {
  readonly total_cost_usd: number;
  readonly total_duration_ms: number;
  readonly total_api_duration_ms: number;
  readonly total_lines_added: number;
  readonly total_lines_removed: number;
}

const readCost: Read<HookCost> = (value) => {
  const o = fields(value, null);
  return {
    total_cost_usd: field(o, "total_cost_usd", number),
    total_duration_ms: field(o, "total_duration_ms", number),
    total_api_duration_ms: field(o, "total_api_duration_ms", number),
    total_lines_added: field(o, "total_lines_added", number),
    total_lines_removed: field(o, "total_lines_removed", number),
  };
};

export const costOf = (hook: CheckedHookData): Outcome<HookCost> =>
  sectionOf(hook, "cost", readCost);

// The tokens of the window's last call.
export interface HookUsage {
  readonly input_tokens: number;
  readonly cache_creation_input_tokens: number;
  readonly cache_read_input_tokens: number;
}

// `current_usage` is null before the session's first response and right
// after a /compact, and absent from a Claude Code before 2.0.70.
export interface HookContextWindow {
  readonly context_window_size: number;
  readonly used_percentage: number | null;
  readonly remaining_percentage: number | null;
  readonly current_usage?: HookUsage | null;
}

const readUsage: Read<HookUsage> = (value) => {
  const o = fields(value, null);
  return {
    input_tokens: field(o, "input_tokens", number),
    cache_creation_input_tokens: field(
      o,
      "cache_creation_input_tokens",
      number,
    ),
    cache_read_input_tokens: field(o, "cache_read_input_tokens", number),
  };
};

const readContextWindow: Read<HookContextWindow> = (value) => {
  const o = fields(value, null);
  return {
    context_window_size: field(o, "context_window_size", number),
    used_percentage: numberOrNull(o, "used_percentage"),
    remaining_percentage: numberOrNull(o, "remaining_percentage"),
    ...(o.current_usage === null
      ? { current_usage: null }
      : optional(o, "current_usage", readUsage)),
  };
};

export const contextWindowOf = (
  hook: CheckedHookData,
): Outcome<HookContextWindow> =>
  sectionOf(hook, "context_window", readContextWindow);

export interface HookRateWindow {
  readonly used_percentage: number;
  readonly resets_at: number;
}

export interface HookRateLimits {
  readonly five_hour?: HookRateWindow;
  readonly seven_day?: HookRateWindow;
}

const readRateWindow: Read<HookRateWindow> = (value) => {
  const o = fields(value, null);
  return {
    used_percentage: field(o, "used_percentage", number),
    resets_at: field(o, "resets_at", number),
  };
};

const readRateLimits: Read<HookRateLimits> = (value) => {
  const o = fields(value, null);
  return {
    ...optional(o, "five_hour", readRateWindow),
    ...optional(o, "seven_day", readRateWindow),
  };
};

export const rateLimitsOf = (hook: CheckedHookData): Outcome<HookRateLimits> =>
  sectionOf(hook, "rate_limits", readRateLimits);

// [LAW:no-silent-failure] What the bar says of the sections it could not
// read, one line each, or null when it read every one it was sent.
export const hookSectionsError = (hook: CheckedHookData): string | null =>
  [costOf(hook), contextWindowOf(hook), rateLimitsOf(hook)]
    .flatMap((section) => (section.kind === "failed" ? [section.reason] : []))
    .join("\n") || null;
